import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getSqlite } from "./index";

export function initializeScheduleDatabase(db: Database.Database = getSqlite()) {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS schedule_installation (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        id TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS schedule_plans (
        id TEXT PRIMARY KEY,
        owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        installation TEXT NOT NULL REFERENCES schedule_installation(id),
        request_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        definition TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        state TEXT NOT NULL CHECK(state IN ('active','paused','ended')),
        next_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(owner, request_id),
        UNIQUE(owner, id)
      );
      CREATE INDEX IF NOT EXISTS schedule_due ON schedule_plans(owner, state, next_at);
      CREATE TABLE IF NOT EXISTS schedule_proposals (
        id TEXT PRIMARY KEY,
        owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        task_id INTEGER NOT NULL,
        call_id TEXT NOT NULL,
        draft TEXT,
        expires_at INTEGER NOT NULL,
        review_id TEXT,
        review_hash TEXT,
        first_at INTEGER,
        plan_id TEXT REFERENCES schedule_plans(id),
        UNIQUE(run_id, task_id, call_id)
      );
      CREATE TABLE IF NOT EXISTS schedule_occurrences (
        id TEXT PRIMARY KEY,
        owner INTEGER NOT NULL,
        plan_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        scheduled_at INTEGER,
        request_id TEXT,
        from_at INTEGER,
        recorded_at INTEGER NOT NULL,
        decision TEXT NOT NULL,
        thread_id TEXT,
        run_id TEXT,
        CHECK ((request_id IS NULL) <> (scheduled_at IS NULL)),
        CHECK ((thread_id IS NULL) = (run_id IS NULL)),
        FOREIGN KEY(owner, plan_id) REFERENCES schedule_plans(owner, id) ON DELETE CASCADE,
        UNIQUE(owner, plan_id, scheduled_at),
        UNIQUE(owner, plan_id, request_id)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS schedule_bound_run ON schedule_occurrences(run_id) WHERE run_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS schedule_thread ON schedule_occurrences(owner,thread_id) WHERE run_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS schedule_history ON schedule_occurrences(owner, plan_id, recorded_at);
      CREATE INDEX IF NOT EXISTS schedule_results ON schedule_occurrences(owner,recorded_at);
      CREATE TABLE IF NOT EXISTS schedule_deliveries (
        id TEXT PRIMARY KEY,
        occurrence_id TEXT NOT NULL REFERENCES schedule_occurrences(id) ON DELETE CASCADE,
        event TEXT NOT NULL,
        event_key TEXT NOT NULL,
        status TEXT NOT NULL,
        UNIQUE(occurrence_id,event_key)
      );
    `);
    const occurrences = db.prepare("PRAGMA table_info(schedule_occurrences)").all() as { name: string }[];
    if (!occurrences.some((c) => c.name === "notification")) {
      db.exec(`ALTER TABLE schedule_occurrences ADD COLUMN title TEXT;
        ALTER TABLE schedule_occurrences ADD COLUMN reminder TEXT;
        ALTER TABLE schedule_occurrences ADD COLUMN notification TEXT`);
    }
    if (!occurrences.some((c) => c.name === "fingerprint")) {
      db.exec(`ALTER TABLE schedule_occurrences ADD COLUMN fingerprint TEXT;
        ALTER TABLE schedule_occurrences ADD COLUMN source_revision INTEGER;
        ALTER TABLE schedule_occurrences ADD COLUMN source_read INTEGER;
        ALTER TABLE schedule_occurrences ADD COLUMN source_offset INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX schedule_monitor_cursor ON schedule_occurrences(owner,plan_id,source_revision)
          WHERE fingerprint IS NOT NULL`);
    }
    // The login marker invalidates pending grants across account changes. It
    // cannot activate a session. Existing file plans require reconfirmation.
    const install = db.prepare("PRAGMA table_info(schedule_installation)").all() as { name: string }[];
    if (!install.some((c) => c.name === "login_id")) {
      db.exec(
        "ALTER TABLE schedule_installation ADD COLUMN login_key TEXT; ALTER TABLE schedule_installation ADD COLUMN login_id TEXT",
      );
    }
    const plans = db.prepare("PRAGMA table_info(schedule_plans)").all() as { name: string }[];
    if (!plans.some((c) => c.name === "scope_revision")) {
      db.exec(
        "ALTER TABLE schedule_plans ADD COLUMN resource_key TEXT; ALTER TABLE schedule_plans ADD COLUMN scope_revision INTEGER NOT NULL DEFAULT 1",
      );
    }
    db.prepare("INSERT OR IGNORE INTO schedule_installation(singleton,id) VALUES(1,?)").run(randomUUID());
  }).immediate();
}
