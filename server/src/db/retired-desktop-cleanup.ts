import type Database from "better-sqlite3";

// DSK-024: one-time upgrade migration. No migration ledger is necessary:
// absent retired objects are the completion condition. Remove this migration
// once pre-retirement databases are no longer supported for direct upgrades.
// Children precede parents. All table names are an exact retired-domain allowlist.
const retiredTables = [
  "notion_activities",
  "notion_access_points",
  "notion_connections",
  // CJ-02. Attachment paths can point to shared files. Only retire the database records.
  "knowledge_viewpoint_evidence",
  "knowledge_viewpoint_versions",
  "knowledge_viewpoints",
  "knowledge_topic_evidence",
  "knowledge_topics",
  "knowledge_concept_edges",
  "knowledge_concept_evidence",
  "knowledge_concepts",
  "knowledge_query_logs",
  "knowledge_maintenance_runs",
  "knowledge_insights",
  "knowledge_relations",
  "knowledge_tags_evolution_legacy",
  "knowledge_tags_evolution",
  "knowledge_evidence_units",
  "knowledge_attachments",
  "knowledge_captures",
  "mcp_marketplace_servers",
  "mcp_marketplace_sync_state",
  "mail_messages",
  "mail_folders",
  "mail_accounts",
  "news_item_embeddings",
  "news_items",
  "news_feed_subscriptions",
  "news_hub_source_states",
  "news_hub_settings",
] as const;
const retiredTypes = ["news_hub", "codegraph", "evolving_knowledge"] as const;

export const migrateRetiredDesktopData = (db: Database.Database) => {
  if (db.pragma("foreign_keys", { simple: true }) !== 1) {
    throw new Error("Retirement cleanup requires foreign_keys=ON");
  }
  const exists = (name: string) => Boolean(db.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
  ).get(name));
  const typeList = "(" + retiredTypes.map(() => "?").join(", ") + ")";
  const hasRetiredRows = (table: string, column: string) =>
    exists(table) && Boolean(db.prepare(
      "SELECT 1 FROM " + table + " WHERE " + column + " IN " + typeList + " LIMIT 1",
    ).get(...retiredTypes));
  return db.transaction(() => {
    const hasDefinitions = exists("micro_app_definitions");
    const hasCaptureFlag = exists("threads") && Boolean(db.prepare(
      "SELECT 1 FROM pragma_table_info('threads') WHERE name = 'evolving_knowledge_enabled'",
    ).get());
    if (!hasCaptureFlag && !retiredTables.some(exists) &&
        !hasRetiredRows("micro_app_definitions", "type") &&
        !hasRetiredRows("micro_app_provider_configs", "app") &&
        !hasRetiredRows("micro_app_capability_bindings", "micro_app_code")) {
      return { droppedTables: [], removedDefinitions: 0, removedBindings: 0 };
    }
    const allTables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
    const targets = new Set<string>(retiredTables);
    const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
    // Reject unexpected inbound foreign keys instead of cascading into unrelated data.
    for (const { name } of allTables) {
      if (targets.has(name)) continue;
      const refs = db.prepare("PRAGMA foreign_key_list(" + quote(name) + ")").all() as Array<{ table: string; from: string }>;
      for (const ref of refs) {
        if (targets.has(ref.table) ||
            (ref.table === "micro_app_definitions" &&
              !(name === "integration_capability_micro_app_bindings" && ref.from === "micro_app_definition_id"))) {
          throw new Error("Unexpected foreign key from " + name + " to " + ref.table);
        }
      }
    }
    const mutatedSharedTables = new Set(["micro_app_definitions", "integration_capability_micro_app_bindings", "micro_app_provider_configs", "micro_app_capability_bindings"]);
    const triggers = db.prepare("SELECT name, tbl_name FROM sqlite_master WHERE type='trigger'").all() as Array<{name: string; tbl_name: string}>;
    for (const trigger of triggers) {
      if (mutatedSharedTables.has(trigger.tbl_name)) throw new Error("Unexpected trigger on cleanup target: " + trigger.name);
    }
    const droppedTables: string[] = [];
    let removedBindings = 0;
    let removedDefinitions = 0;
    if (hasDefinitions) {
      if (exists("integration_capability_micro_app_bindings")) {
        removedBindings += db.prepare(
          "DELETE FROM integration_capability_micro_app_bindings WHERE micro_app_definition_id IN (SELECT id FROM micro_app_definitions WHERE type IN " + typeList + ")",
        ).run(...retiredTypes).changes;
      }
      removedDefinitions = db.prepare("DELETE FROM micro_app_definitions WHERE type IN " + typeList).run(...retiredTypes).changes;
    }
    if (exists("micro_app_provider_configs")) {
      removedBindings += db.prepare("DELETE FROM micro_app_provider_configs WHERE app IN " + typeList).run(...retiredTypes).changes;
    }
    if (exists("micro_app_capability_bindings")) {
      removedBindings += db.prepare("DELETE FROM micro_app_capability_bindings WHERE micro_app_code IN " + typeList).run(...retiredTypes).changes;
    }
    for (const name of retiredTables) {
      if (!exists(name)) continue;
      db.exec("DROP TABLE " + quote(name));
      droppedTables.push(name);
    }
    if (hasCaptureFlag) {
      db.exec("ALTER TABLE threads DROP COLUMN evolving_knowledge_enabled");
    }
    const violations = db.pragma("foreign_key_check");
    if (Array.isArray(violations) && violations.length > 0) {
      throw new Error("Foreign key check failed; retirement cleanup rolled back");
    }
    if (db.pragma("integrity_check", { simple: true }) !== "ok") {
      throw new Error("Integrity check failed; retirement cleanup rolled back");
    }
    return { droppedTables, removedDefinitions, removedBindings };
  }).immediate();
};
