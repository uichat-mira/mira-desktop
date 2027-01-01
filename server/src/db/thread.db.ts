import { EFFORT_SQL_VALUES } from "@/agent/execution-settings";
import { initializeThreadRoleBindings } from "./role-lifecycle";
import { getSqlite } from "@/db";
import { applySqliteConnectionPragmas } from "@/db/init-utils";
import { hasSqliteColumn, hasSqliteTable } from "@/db/sqlite-utils";

const createThreadTables = () => {
  const sqlite = getSqlite();

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS chat_workspaces (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      root_path TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT '',
      model_name TEXT,
      workspace_id TEXT REFERENCES chat_workspaces(id) ON DELETE SET NULL,
      knowledge_base_id TEXT REFERENCES knowledge_bases(id) ON DELETE CASCADE,
      role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
      agent_execution_strength TEXT CHECK (agent_execution_strength IN (${EFFORT_SQL_VALUES})),
      tool_approval_threshold TEXT CHECK (tool_approval_threshold IN ('off', 'low', 'medium', 'high')),
      context_summary TEXT,
      context_summary_updated_at TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
      content TEXT NOT NULL,
      parts_json TEXT,
      metadata TEXT DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_chat_workspaces_user_id ON chat_workspaces(user_id);
    CREATE INDEX IF NOT EXISTS idx_chat_workspaces_status ON chat_workspaces(status);
    CREATE INDEX IF NOT EXISTS idx_chat_workspaces_updated_at ON chat_workspaces(updated_at);
    CREATE INDEX IF NOT EXISTS idx_threads_user_id ON threads(user_id);
    CREATE INDEX IF NOT EXISTS idx_threads_workspace_id ON threads(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
    CREATE INDEX IF NOT EXISTS idx_threads_updated_at ON threads(updated_at);

    CREATE TABLE IF NOT EXISTS remote_thread_workspaces (
      thread_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      host_id TEXT NOT NULL,
      mobile_device_id TEXT NOT NULL,
      workspace_kind TEXT CHECK (workspace_kind = 'private'),
      workspace_root TEXT,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'ended')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      ended_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_remote_thread_workspaces_user_id
      ON remote_thread_workspaces(user_id);
    CREATE INDEX IF NOT EXISTS idx_remote_thread_workspaces_status
      ON remote_thread_workspaces(status);

    CREATE TABLE IF NOT EXISTS conversation_artifacts (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_root_path TEXT NOT NULL,
      source_relative_path TEXT NOT NULL,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('temporary', 'final')),
      mime_type TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_thread_id ON conversation_artifacts(thread_id);
    CREATE INDEX IF NOT EXISTS idx_messages_thread_id ON messages(thread_id);
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);

    CREATE TABLE IF NOT EXISTS storage_file_owners (
      kind TEXT NOT NULL CHECK (kind IN ('attachment', 'tts')),
      file_name TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      stamp TEXT NOT NULL,
      PRIMARY KEY (kind, file_name)
    );
    CREATE INDEX IF NOT EXISTS idx_storage_file_owners_user ON storage_file_owners(user_id);

    CREATE TABLE IF NOT EXISTS storage_pending_files (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_storage_pending_user ON storage_pending_files(user_id);

    CREATE TABLE IF NOT EXISTS canonical_message_cleanup_jobs (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'failed')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_canonical_message_cleanup_delivery
      ON canonical_message_cleanup_jobs(state, next_attempt_at);

    CREATE TABLE IF NOT EXISTS host_notification_identity (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      host_id TEXT NOT NULL UNIQUE,
      public_key TEXT NOT NULL,
      private_key_encrypted TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      rotated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS host_notification_binding_requests (
      nonce TEXT PRIMARY KEY,
      installation_id TEXT NOT NULL,
      origin_remote_device_id TEXT NOT NULL,
      owner_user_id INTEGER NOT NULL,
      source_scope_json TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_host_notification_binding_requests_installation
      ON host_notification_binding_requests(installation_id);
    CREATE INDEX IF NOT EXISTS idx_host_notification_binding_requests_device
      ON host_notification_binding_requests(origin_remote_device_id);
    CREATE INDEX IF NOT EXISTS idx_host_notification_binding_requests_expires
      ON host_notification_binding_requests(expires_at);

    CREATE TABLE IF NOT EXISTS host_notification_bindings (
      installation_id TEXT PRIMARY KEY,
      origin_remote_device_id TEXT NOT NULL,
      owner_user_id INTEGER NOT NULL,
      broker_base_url TEXT NOT NULL,
      delivery_token_encrypted TEXT NOT NULL,
      source_scope_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'revoked')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_host_notification_bindings_status
      ON host_notification_bindings(status);
    CREATE INDEX IF NOT EXISTS idx_host_notification_bindings_device
      ON host_notification_bindings(origin_remote_device_id);

    CREATE TABLE IF NOT EXISTS host_notification_binding_scopes (
      installation_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      PRIMARY KEY (installation_id, source_id)
    );

    CREATE INDEX IF NOT EXISTS idx_host_notification_binding_scopes_source
      ON host_notification_binding_scopes(source_id);

    CREATE TABLE IF NOT EXISTS notification_outbox (
      id TEXT PRIMARY KEY,
      -- Opaque identity by design: no FK. Outbox history must survive
      -- binding deletion/revocation until the worker records a terminal state.
      installation_id TEXT NOT NULL,
      canonical_message_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      eligibility_event TEXT NOT NULL DEFAULT 'final_transition_first_seen'
        CHECK (eligibility_event = 'final_transition_first_seen'),
      state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'delivered', 'failed', 'expired')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (installation_id, canonical_message_id, eligibility_event)
    );

    CREATE INDEX IF NOT EXISTS idx_notification_outbox_delivery
      ON notification_outbox(state, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_notification_outbox_source
      ON notification_outbox(source_id);
  `);
};


const rebuildNotificationOutboxForDurableHistory = () => {
  const sqlite = getSqlite();
  if (!hasSqliteTable(sqlite, "notification_outbox")) return;

  const foreignKeys = sqlite
    .prepare("PRAGMA foreign_key_list(notification_outbox)")
    .all() as Array<{ table: string }>;
  if (foreignKeys.length === 0) return;

  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");
  try {
    sqlite.exec(`
      ALTER TABLE notification_outbox RENAME TO notification_outbox_legacy;

      CREATE TABLE notification_outbox (
        id TEXT PRIMARY KEY,
        installation_id TEXT NOT NULL,
        canonical_message_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        eligibility_event TEXT NOT NULL DEFAULT 'final_transition_first_seen'
          CHECK (eligibility_event = 'final_transition_first_seen'),
        state TEXT NOT NULL DEFAULT 'pending'
          CHECK (state IN ('pending', 'delivered', 'failed', 'expired')),
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        last_error TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (installation_id, canonical_message_id, eligibility_event)
      );

      INSERT INTO notification_outbox (
        id,
        installation_id,
        canonical_message_id,
        source_id,
        eligibility_event,
        state,
        attempt_count,
        next_attempt_at,
        expires_at,
        last_error,
        created_at,
        updated_at
      )
      SELECT
        id,
        installation_id,
        canonical_message_id,
        source_id,
        eligibility_event,
        state,
        attempt_count,
        next_attempt_at,
        expires_at,
        last_error,
        created_at,
        updated_at
      FROM notification_outbox_legacy;

      DROP TABLE notification_outbox_legacy;

      CREATE INDEX IF NOT EXISTS idx_notification_outbox_delivery
        ON notification_outbox(state, next_attempt_at);
      CREATE INDEX IF NOT EXISTS idx_notification_outbox_source
        ON notification_outbox(source_id);
    `);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
};


const migrateConversationArtifactsOffWorkdirIdentity = () => {
  const sqlite = getSqlite();
  if (!hasSqliteTable(sqlite, "conversation_artifacts")) return;

  const hasSourceRoot = hasSqliteColumn(
    sqlite,
    "conversation_artifacts",
    "source_root_path",
  );
  const hasWorkdirId = hasSqliteColumn(
    sqlite,
    "conversation_artifacts",
    "workdir_id",
  );

  if (hasSourceRoot && !hasWorkdirId) return;
  if (!hasWorkdirId) {
    throw new Error(
      "conversation_artifacts has neither source_root_path nor legacy workdir_id",
    );
  }
  if (!hasSqliteTable(sqlite, "conversation_workdirs")) {
    throw new Error(
      "Legacy conversation artifacts require conversation_workdirs for source-root migration",
    );
  }

  const unresolved = sqlite
    .prepare(`
      SELECT COUNT(*) AS count
      FROM conversation_artifacts AS artifact
      LEFT JOIN conversation_workdirs AS workdir
        ON workdir.id = artifact.workdir_id
      WHERE workdir.root_path IS NULL OR workdir.root_path = ''
    `)
    .get() as { count: number };
  if (unresolved.count > 0) {
    throw new Error(
      `Cannot migrate ${unresolved.count} conversation artifact(s) without a stable source root`,
    );
  }

  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");
  try {
    sqlite.exec(
      "ALTER TABLE conversation_artifacts RENAME TO conversation_artifacts_workdir_legacy",
    );
    sqlite.exec(`
      CREATE TABLE conversation_artifacts (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        source_root_path TEXT NOT NULL,
        source_relative_path TEXT NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('temporary', 'final')),
        mime_type TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    sqlite.exec(`
      INSERT INTO conversation_artifacts (
        id,
        thread_id,
        user_id,
        source_root_path,
        source_relative_path,
        lifecycle,
        mime_type,
        created_at,
        updated_at
      )
      SELECT
        artifact.id,
        artifact.thread_id,
        artifact.user_id,
        workdir.root_path,
        artifact.source_relative_path,
        artifact.lifecycle,
        artifact.mime_type,
        artifact.created_at,
        artifact.updated_at
      FROM conversation_artifacts_workdir_legacy AS artifact
      JOIN conversation_workdirs AS workdir
        ON workdir.id = artifact.workdir_id;
    `);
    sqlite.exec(`
      DROP TABLE conversation_artifacts_workdir_legacy;
      CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_thread_id
        ON conversation_artifacts(thread_id);
      CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_source_root_path
        ON conversation_artifacts(source_root_path);
    `);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
};

const retireConversationWorkdirTable = () => {
  const sqlite = getSqlite();
  if (!hasSqliteTable(sqlite, "conversation_workdirs")) return;
  sqlite.exec("DROP TABLE conversation_workdirs");
};

const ensureConversationArtifactIndexes = () => {
  const sqlite = getSqlite();
  if (!hasSqliteTable(sqlite, "conversation_artifacts")) return;
  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_thread_id ON conversation_artifacts(thread_id)",
  );
  if (
    hasSqliteColumn(sqlite, "conversation_artifacts", "source_root_path")
  ) {
    sqlite.exec(
      "CREATE INDEX IF NOT EXISTS idx_conversation_artifacts_source_root_path ON conversation_artifacts(source_root_path)",
    );
  }
};

const createAgentRunTables = () => {
  const sqlite = getSqlite();

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
      thread_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      goal_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'waiting_user', 'completed', 'failed', 'blocked', 'cancelled')),
      observations_json TEXT NOT NULL DEFAULT '[]',
      trace_id TEXT NOT NULL,
      blocked_reason TEXT,
      terminal_reason TEXT,
      pending_approval_json TEXT,
      approved_invocations_json TEXT NOT NULL DEFAULT '[]',
      context_budget_json TEXT,
      selected_capability_id TEXT,
      selected_tool_id TEXT,
      pending_tool_call_json TEXT,
      last_tool_execution_json TEXT,
      assistant_message_id TEXT,
      assistant_parent_id TEXT,
      runtime_input_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_agent_runs_thread_id ON agent_runs(thread_id);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_user_id ON agent_runs(user_id);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_trace_id ON agent_runs(trace_id);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_updated_at ON agent_runs(updated_at);
  `);
};

const rebuildAgentRunsWithoutStaticPlan = () => {
  const sqlite = getSqlite();
  if (
    !hasSqliteTable(sqlite, "agent_runs") ||
    (!hasSqliteColumn(sqlite, "agent_runs", "plan_json") &&
      !hasSqliteColumn(sqlite, "agent_runs", "current_step_id"))
  ) {
    return;
  }

  // Existing databases may still have the old NOT NULL plan column. Rebuild
  // the table once so runtime persistence no longer carries static plan state.
  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");
  try {
    sqlite.exec("ALTER TABLE agent_runs RENAME TO agent_runs_static_plan_legacy");
    createAgentRunTables();

    const legacyColumns = new Set(
      (sqlite
        .prepare("PRAGMA table_info(agent_runs_static_plan_legacy)")
        .all() as Array<{ name: string }>).map((column) => column.name),
    );
    const column = (name: string, fallback: string) =>
      legacyColumns.has(name) ? name : fallback;

    sqlite.exec(`
      INSERT INTO agent_runs (
        id, thread_id, user_id, goal_json, status, observations_json,
        trace_id, blocked_reason, terminal_reason, pending_approval_json,
        approved_invocations_json, context_budget_json, selected_tool_id,
        pending_tool_call_json, last_tool_execution_json, assistant_message_id,
        assistant_parent_id, runtime_input_json, created_at, updated_at
      )
      SELECT
        id,
        thread_id,
        user_id,
        goal_json,
        status,
        ${column("observations_json", "'[]'")},
        trace_id,
        ${column("blocked_reason", "NULL")},
        ${column("terminal_reason", "NULL")},
        ${column("pending_approval_json", "NULL")},
        ${column("approved_invocations_json", "'[]'")},
        ${column("context_budget_json", "NULL")},
        ${column("selected_tool_id", "NULL")},
        ${column("pending_tool_call_json", "NULL")},
        ${column("last_tool_execution_json", "NULL")},
        ${column("assistant_message_id", "NULL")},
        ${column("assistant_parent_id", "NULL")},
        ${column("runtime_input_json", "NULL")},
        created_at,
        updated_at
      FROM agent_runs_static_plan_legacy;
    `);
    sqlite.exec("DROP TABLE agent_runs_static_plan_legacy");
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
};

const hasMessagesForeignKeyToLegacyThreads = () => {
  const sqlite = getSqlite();

  if (!hasSqliteTable(sqlite, "messages")) {
    return false;
  }

  const rows = sqlite
    .prepare("PRAGMA foreign_key_list(messages)")
    .all() as Array<{ table: string }>;

  return rows.some((row) => row.table === "threads_legacy");
};

const rebuildMessagesTableForThreadSupport = () => {
  const sqlite = getSqlite();

  const hasMessagesTable = hasSqliteTable(sqlite, "messages");
  const hasPartsJsonColumn = hasSqliteColumn(sqlite, "messages", "parts_json");
  const hasLegacyThreadForeignKey = hasMessagesForeignKeyToLegacyThreads();

  if (!hasMessagesTable || (hasPartsJsonColumn && !hasLegacyThreadForeignKey)) {
    return;
  }

    sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");

  try {
    sqlite.exec("ALTER TABLE messages RENAME TO messages_legacy");

    sqlite.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
        content TEXT NOT NULL,
        parts_json TEXT,
        metadata TEXT DEFAULT '{}',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    sqlite.exec(`
      INSERT INTO messages (
        id,
        thread_id,
        role,
        content,
        parts_json,
        metadata,
        created_at
      )
      SELECT
        id,
        thread_id,
        role,
        content,
        NULL,
        COALESCE(metadata, '{}'),
        created_at
      FROM messages_legacy;
    `);

    sqlite.exec(`
      DROP TABLE messages_legacy;
      CREATE INDEX IF NOT EXISTS idx_messages_thread_id ON messages(thread_id);
      CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at);
    `);

    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
};

const rebuildThreadsTableForWorkspaceSupport = () => {
  const sqlite = getSqlite();

  const hasThreadsTable = hasSqliteTable(sqlite, "threads");
  const hasWorkspaceColumn = hasSqliteColumn(sqlite, "threads", "workspace_id");

  if (!hasThreadsTable || hasWorkspaceColumn) {
    return;
  }

  const hasKnowledgeBaseColumn = hasSqliteColumn(
    sqlite,
    "threads",
    "knowledge_base_id",
  );
  const hasRoleIdColumn = hasSqliteColumn(sqlite, "threads", "role_id");
  const hasToolApprovalThresholdColumn = hasSqliteColumn(sqlite, "threads", "tool_approval_threshold");
  const hasAgentExecutionStrengthColumn = hasSqliteColumn(sqlite, "threads", "agent_execution_strength");
  const hasContextSummaryColumn = hasSqliteColumn(
    sqlite,
    "threads",
    "context_summary",
  );
  const hasContextSummaryUpdatedAtColumn = hasSqliteColumn(
    sqlite,
    "threads",
    "context_summary_updated_at",
  );

  sqlite.exec("PRAGMA foreign_keys = OFF");
  sqlite.exec("BEGIN");

  try {
    sqlite.exec("ALTER TABLE threads RENAME TO threads_legacy");

    sqlite.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        model_name TEXT,
        workspace_id TEXT REFERENCES chat_workspaces(id) ON DELETE SET NULL,
        knowledge_base_id TEXT REFERENCES knowledge_bases(id) ON DELETE CASCADE,
        role_id TEXT REFERENCES roles(id) ON DELETE SET NULL,
        agent_execution_strength TEXT CHECK (agent_execution_strength IN (${EFFORT_SQL_VALUES})),
        tool_approval_threshold TEXT CHECK (tool_approval_threshold IN ('off', 'low', 'medium', 'high')),
        context_summary TEXT,
        context_summary_updated_at TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);

    sqlite.exec(`
      INSERT INTO threads (
        id,
        user_id,
        title,
        model_name,
        workspace_id,
        knowledge_base_id,
        role_id,
        agent_execution_strength,
        tool_approval_threshold,
        context_summary,
        context_summary_updated_at,
        status,
        created_at,
        updated_at
      )
      SELECT
        id,
        user_id,
        title,
        model_name,
        NULL,
        ${hasKnowledgeBaseColumn ? "knowledge_base_id" : "NULL"},
        ${hasRoleIdColumn ? "role_id" : "NULL"},
        ${hasAgentExecutionStrengthColumn ? "agent_execution_strength" : "NULL"},
        ${hasToolApprovalThresholdColumn ? "tool_approval_threshold" : "NULL"},
        ${hasContextSummaryColumn ? "context_summary" : "NULL"},
        ${hasContextSummaryUpdatedAtColumn ? "context_summary_updated_at" : "NULL"},
        status,
        created_at,
        updated_at
      FROM threads_legacy;
    `);

    sqlite.exec(`
      DROP TABLE threads_legacy;
      CREATE INDEX IF NOT EXISTS idx_threads_user_id ON threads(user_id);
      CREATE INDEX IF NOT EXISTS idx_threads_workspace_id ON threads(workspace_id);
      CREATE INDEX IF NOT EXISTS idx_threads_knowledge_base ON threads(knowledge_base_id);
      CREATE INDEX IF NOT EXISTS idx_threads_role_id ON threads(role_id);
      CREATE INDEX IF NOT EXISTS idx_threads_status ON threads(status);
      CREATE INDEX IF NOT EXISTS idx_threads_updated_at ON threads(updated_at);
    `);

    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  } finally {
    sqlite.exec("PRAGMA foreign_keys = ON");
  }
};

const ensureThreadKnowledgeBaseColumn = () => {
  const sqlite = getSqlite();

  const hasKnowledgeBaseColumn = hasSqliteColumn(
    sqlite,
    "threads",
    "knowledge_base_id",
  );

  if (!hasKnowledgeBaseColumn) {
    sqlite.exec(`
      ALTER TABLE threads
      ADD COLUMN knowledge_base_id TEXT REFERENCES knowledge_bases(id) ON DELETE CASCADE;
    `);
  }

  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS idx_threads_knowledge_base ON threads(knowledge_base_id);",
  );
};

const ensureThreadWorkspaceColumn = () => {
  const sqlite = getSqlite();

  if (!hasSqliteColumn(sqlite, "threads", "workspace_id")) {
    sqlite.exec(`
      ALTER TABLE threads
      ADD COLUMN workspace_id TEXT REFERENCES chat_workspaces(id) ON DELETE SET NULL;
    `);
  }

  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS idx_threads_workspace_id ON threads(workspace_id);",
  );
};

const ensureThreadRoleColumn = () => {
  const sqlite = getSqlite();

  const hasRoleIdColumn = hasSqliteColumn(sqlite, "threads", "role_id");
  if (!hasRoleIdColumn) {
    sqlite.exec(`
      ALTER TABLE threads
      ADD COLUMN role_id TEXT REFERENCES roles(id) ON DELETE SET NULL;
    `);
  }

  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS idx_threads_role_id ON threads(role_id);",
  );
};

const ensureThreadExecutionSettings = () => {
  const sqlite = getSqlite();

  if (!hasSqliteColumn(sqlite, "threads", "agent_execution_strength")) {
    sqlite.exec(`ALTER TABLE threads ADD COLUMN agent_execution_strength TEXT CHECK (agent_execution_strength IN (${EFFORT_SQL_VALUES}))`);
  }

  const definition=(sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='threads'").get() as {sql:string}).sql;
  if(!definition.includes("'xhigh'"))sqlite.transaction(()=>{
    sqlite.exec("ALTER TABLE threads RENAME COLUMN agent_execution_strength TO retired_effort");
    sqlite.exec(`ALTER TABLE threads ADD COLUMN agent_execution_strength TEXT CHECK (agent_execution_strength IN (${EFFORT_SQL_VALUES}))`);
    sqlite.exec("UPDATE threads SET agent_execution_strength=retired_effort");
    sqlite.exec("ALTER TABLE threads DROP COLUMN retired_effort");
  })();
  if (!hasSqliteColumn(sqlite, "threads", "tool_approval_threshold")) {
    sqlite.exec("ALTER TABLE threads ADD COLUMN tool_approval_threshold TEXT CHECK (tool_approval_threshold IN ('off', 'low', 'medium', 'high'))");
  }

  if (!hasSqliteColumn(sqlite, "threads", "temporary")) {
    sqlite.exec("ALTER TABLE threads ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasSqliteColumn(sqlite, "threads", "image_enabled")) {
    sqlite.exec("ALTER TABLE threads ADD COLUMN image_enabled INTEGER NOT NULL DEFAULT 0");
  }
};

const ensureThreadContextSummaryColumns = () => {
  const sqlite = getSqlite();

  if (!hasSqliteColumn(sqlite, "threads", "context_summary")) {
    sqlite.exec(`
      ALTER TABLE threads
      ADD COLUMN context_summary TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "threads", "context_summary_updated_at")) {
    sqlite.exec(`
      ALTER TABLE threads
      ADD COLUMN context_summary_updated_at TEXT;
    `);
  }
};

const ensureMessagePartsJsonColumn = () => {
  const sqlite = getSqlite();

  const hasPartsJsonColumn = hasSqliteColumn(sqlite, "messages", "parts_json");

  if (!hasPartsJsonColumn) {
    sqlite.exec(`
      ALTER TABLE messages
      ADD COLUMN parts_json TEXT;
    `);
  }
};

const ensureAgentRunMessageLinkColumns = () => {
  const sqlite = getSqlite();

  if (!hasSqliteColumn(sqlite, "agent_runs", "assistant_message_id")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN assistant_message_id TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "assistant_parent_id")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN assistant_parent_id TEXT;
    `);
  }
};

const ensureAgentRunExecutionStateColumns = () => {
  const sqlite = getSqlite();

  // Discovery pointer for post-answer Pi work. Task state belongs to the
  // original Pi session. Unselected turns never carry a grant.
  if (!hasSqliteColumn(sqlite, "agent_runs", "preference_grant"))
    sqlite.exec("ALTER TABLE agent_runs ADD COLUMN preference_grant TEXT");
  sqlite.exec("CREATE INDEX IF NOT EXISTS idx_preference_grant ON agent_runs(status) WHERE preference_grant IS NOT NULL");

  if (!hasSqliteColumn(sqlite, "agent_runs", "blocked_reason")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN blocked_reason TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "terminal_reason")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN terminal_reason TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "approved_invocations_json")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN approved_invocations_json TEXT NOT NULL DEFAULT '[]';
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "pending_tool_call_json")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN pending_tool_call_json TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "last_tool_execution_json")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN last_tool_execution_json TEXT;
    `);
  }

  if (!hasSqliteColumn(sqlite, "agent_runs", "selected_tool_id")) {
    sqlite.exec(`
      ALTER TABLE agent_runs
      ADD COLUMN selected_tool_id TEXT;
    `);
  }
};

export const initializeThreadDatabase = () => {
  try {
    const sqlite = getSqlite();
    applySqliteConnectionPragmas(sqlite);

    rebuildThreadsTableForWorkspaceSupport();
    createThreadTables();
    migrateConversationArtifactsOffWorkdirIdentity();
    ensureConversationArtifactIndexes();
    rebuildMessagesTableForThreadSupport();
    rebuildNotificationOutboxForDurableHistory();
    ensureThreadWorkspaceColumn();
    ensureThreadKnowledgeBaseColumn();
    ensureThreadRoleColumn();
    initializeThreadRoleBindings();
    ensureThreadExecutionSettings();
    ensureThreadContextSummaryColumns();
    ensureMessagePartsJsonColumn();
    rebuildAgentRunsWithoutStaticPlan();
    createAgentRunTables();
    ensureAgentRunExecutionStateColumns();
    ensureAgentRunMessageLinkColumns();
    // A source changed and then changed back must not revive an old grant.
    // The seal lives on the admitted run, never on a client-supplied message.
    if (!hasSqliteColumn(sqlite, "agent_runs", "observation_binding"))
      sqlite.exec("ALTER TABLE agent_runs ADD COLUMN observation_binding TEXT");
    sqlite.exec(`
      CREATE INDEX IF NOT EXISTS idx_observation_parent ON agent_runs(assistant_parent_id)
        WHERE observation_binding IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS memory_source_modified
      AFTER UPDATE OF content, parts_json, thread_id, role, id, created_at ON messages
      WHEN OLD.role='user' AND (NEW.content IS NOT OLD.content OR NEW.parts_json IS NOT OLD.parts_json
        OR NEW.thread_id<>OLD.thread_id OR NEW.role<>OLD.role OR NEW.id<>OLD.id OR NEW.created_at<>OLD.created_at)
      BEGIN
        UPDATE agent_runs SET observation_binding=NULL
        WHERE assistant_parent_id=OLD.id AND observation_binding IS NOT NULL;
      END;
      CREATE TRIGGER IF NOT EXISTS memory_source_deleted AFTER DELETE ON messages WHEN OLD.role='user'
      BEGIN
        UPDATE agent_runs SET observation_binding=NULL
        WHERE assistant_parent_id=OLD.id AND observation_binding IS NOT NULL;
      END;
    `);
    retireConversationWorkdirTable();
    // Kept outside ordinary message projections (history sent to models,
    // summaries, memory, notifications and remote clients).
    sqlite.exec(`CREATE TABLE IF NOT EXISTS local_message_answers (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL UNIQUE,
      answer TEXT NOT NULL
    )`);
    sqlite.exec(`CREATE TABLE IF NOT EXISTS thread_model_bindings (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      provider_id TEXT NOT NULL, model_id TEXT NOT NULL
    )`);
  } catch (error) {
    console.error("Failed to initialize thread database:", error);
    throw error;
  }
};

export const getThreadDatabaseHealth = () => ({
  hasChatWorkspacesTable: hasSqliteTable(getSqlite(), "chat_workspaces"),
  hasThreadsTable: hasSqliteTable(getSqlite(), "threads"),
  hasConversationArtifactSourceRootPathColumn: hasSqliteColumn(
    getSqlite(),
    "conversation_artifacts",
    "source_root_path",
  ),
  hasMessagesTable: hasSqliteTable(getSqlite(), "messages"),
  hasAgentRunsTable: hasSqliteTable(getSqlite(), "agent_runs"),
  hasThreadUserIdColumn: hasSqliteColumn(getSqlite(), "threads", "user_id"),
  hasThreadWorkspaceIdColumn: hasSqliteColumn(
    getSqlite(),
    "threads",
    "workspace_id",
  ),
  hasThreadKnowledgeBaseIdColumn: hasSqliteColumn(
    getSqlite(),
    "threads",
    "knowledge_base_id",
  ),
  hasThreadRoleIdColumn: hasSqliteColumn(getSqlite(), "threads", "role_id"),
  hasThreadAgentExecutionStrengthColumn: hasSqliteColumn(getSqlite(), "threads", "agent_execution_strength"),
});
