import fs from "node:fs";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { migrateRetiredDesktopData } from "./retired-desktop-cleanup.js";

const fixture = fs.readFileSync(new URL("./__fixtures__/retired-desktop-schema.sql", import.meta.url), "utf8");
const openFixture = () => {
  const db = new Database(createTimestampedTestArtifactPath("db", "retirement-cleanup", ".sqlite"));
  db.pragma("foreign_keys = ON");
  db.exec(
    "CREATE TABLE users (id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1);" +
    "CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT); INSERT INTO threads VALUES ('keep','Conversation');" +
    "CREATE TABLE knowledge_bases (id TEXT PRIMARY KEY); INSERT INTO knowledge_bases VALUES ('keep');" +
    "CREATE TABLE micro_app_definitions (id TEXT PRIMARY KEY, type TEXT NOT NULL);" +
    "INSERT INTO micro_app_definitions VALUES ('legacy-news','news_hub'),('legacy-cg','codegraph'),('keep-kb','knowledge_query'),('keep-tts','tts');" +
    "CREATE TABLE integration_capability_micro_app_bindings (id TEXT PRIMARY KEY, micro_app_definition_id TEXT REFERENCES micro_app_definitions(id) ON DELETE CASCADE);" +
    "INSERT INTO integration_capability_micro_app_bindings VALUES ('old-binding','legacy-news'),('keep-binding','keep-kb');" +
    "CREATE TABLE micro_app_provider_configs (app TEXT PRIMARY KEY); INSERT INTO micro_app_provider_configs VALUES ('news_hub'),('tts');" +
    "CREATE TABLE micro_app_capability_bindings (micro_app_code TEXT PRIMARY KEY); INSERT INTO micro_app_capability_bindings VALUES ('codegraph'),('image_generation');"
  );
  db.exec(fixture);
  db.exec(
    "INSERT INTO mail_accounts(id,user_id,smtp_password_encrypted) VALUES ('a',1,'fixture');" +
    "INSERT INTO mail_folders(id,account_id) VALUES ('f','a');" +
    "INSERT INTO mail_messages(id,account_id,folder_id,remote_uid,subject) VALUES ('m','a','f',1,'fixture');" +
    "INSERT INTO news_items(id,title) VALUES ('n','fixture');" +
    "INSERT INTO news_item_embeddings(news_item_id,embedding_json) VALUES ('n','[0.1]');" +
    "INSERT INTO news_hub_settings DEFAULT VALUES;" +
    "INSERT INTO news_hub_source_states(source_key) VALUES ('rss');" +
    "INSERT INTO news_feed_subscriptions(id,source_key,name,feed_url,format,created_at,updated_at) VALUES ('r','rss','fixture','https://example.invalid/rss','rss','2026-01-01','2026-01-01');"
  );
  return db;
};
const tables = (db: Database.Database) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").pluck().all();

describe("DSK-024 one-time retirement migration", () => {
  it("retires only legacy Notion tables and preserves GitHub and MCP credentials", () => {
    const db = new Database(":memory:");
    try {
      db.pragma("foreign_keys = ON");
      db.exec(`
        CREATE TABLE notion_connections (token_encrypted TEXT);
        INSERT INTO notion_connections VALUES ('legacy-token');
        CREATE TABLE notion_access_points (id TEXT);
        CREATE TABLE notion_activities (id TEXT);
        CREATE TABLE github_connections (id TEXT);
        INSERT INTO github_connections VALUES ('keep-github');
        CREATE TABLE external_mcp_servers (id TEXT, secret_json TEXT);
        INSERT INTO external_mcp_servers VALUES ('Notion', '{"oauth":"keep-grant"}');
      `);
      expect(migrateRetiredDesktopData(db).droppedTables).toEqual([
        "notion_activities", "notion_access_points", "notion_connections",
      ]);
      expect(migrateRetiredDesktopData(db).droppedTables).toEqual([]);
      expect(db.prepare("SELECT * FROM github_connections").all()).toEqual([{ id: "keep-github" }]);
      expect(db.prepare("SELECT * FROM external_mcp_servers").all()).toEqual([
        { id: "Notion", secret_json: '{"oauth":"keep-grant"}' },
      ]);
    } finally {
      db.close();
    }
  });


  it("drops only the eight legacy tables, their indexes and retired bindings; repeated execution is a no-op", () => {
    const db = openFixture();
    try {
      const before = tables(db);
      const result = migrateRetiredDesktopData(db);
      expect(result.droppedTables).toHaveLength(8);
      expect(result.removedDefinitions).toBe(2);
      expect(result.removedBindings).toBe(3);
      expect(tables(db)).toEqual(before.filter(name => !result.droppedTables.includes(String(name))));
      expect(db.prepare("SELECT id FROM micro_app_definitions ORDER BY id").pluck().all()).toEqual(["keep-kb", "keep-tts"]);
      expect(db.prepare("SELECT id FROM integration_capability_micro_app_bindings").pluck().all()).toEqual(["keep-binding"]);
      expect(db.prepare("SELECT app FROM micro_app_provider_configs").pluck().all()).toEqual(["tts"]);
      expect(db.prepare("SELECT micro_app_code FROM micro_app_capability_bindings").pluck().all()).toEqual(["image_generation"]);
      expect(db.prepare("SELECT * FROM threads").all()).toEqual([{id:"keep", title:"Conversation"}]);
      expect(db.prepare("SELECT * FROM knowledge_bases").all()).toEqual([{id:"keep"}]);
      expect(db.prepare("SELECT * FROM users").all()).toEqual([{id:1}]);
      for (const name of result.droppedTables) {
        expect(db.prepare("SELECT name FROM sqlite_master WHERE tbl_name=?").all(name)).toEqual([]);
      }
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(db.pragma("integrity_check", {simple:true})).toBe("ok");
      // An unrelated inbound FK would reject a real cleanup. Once migrated,
      // the absent-target fast path must skip the expensive migration checks.
      db.exec("CREATE TABLE post_upgrade(id TEXT PRIMARY KEY, definition_id TEXT REFERENCES micro_app_definitions(id))");
      expect(migrateRetiredDesktopData(db)).toEqual({droppedTables:[],removedDefinitions:0,removedBindings:0});
    } finally { db.close(); }
  });

  it("rejects an unexpected incoming foreign key before modifying anything", () => {
    const db = openFixture();
    try {
      db.exec("CREATE TABLE unexpected_shared(id TEXT PRIMARY KEY, mail_id TEXT REFERENCES mail_accounts(id) ON DELETE CASCADE); INSERT INTO unexpected_shared VALUES ('keep','a')");
      const before = tables(db);
      expect(() => migrateRetiredDesktopData(db)).toThrow(/Unexpected foreign key/);
      expect(tables(db)).toEqual(before);
      expect(db.prepare("SELECT id FROM unexpected_shared").pluck().all()).toEqual(["keep"]);
      expect(db.prepare("SELECT COUNT(*) FROM micro_app_definitions").pluck().get()).toBe(4);
    } finally { db.close(); }
  });

  it("is a no-op for a fresh database without retired tables", () => {
    const db = new Database(createTimestampedTestArtifactPath("db", "retirement-fresh", ".sqlite"));
    try {
      db.pragma("foreign_keys = ON");
      expect(migrateRetiredDesktopData(db)).toEqual({droppedTables:[],removedDefinitions:0,removedBindings:0});
      expect(tables(db)).toEqual([]);
    } finally { db.close(); }
  });
});

it("retires only marketplace caches and preserves installed MCP data on repeated startup", () => {
  const db = new Database(":memory:");
  try {
    db.pragma("foreign_keys = ON");
    db.exec(`
      CREATE TABLE mcp_marketplace_servers (id TEXT PRIMARY KEY);
      CREATE TABLE mcp_marketplace_sync_state (cursor TEXT);
      INSERT INTO mcp_marketplace_servers VALUES ('docs');
      INSERT INTO mcp_marketplace_sync_state VALUES ('old');
      CREATE TABLE external_mcp_servers (id TEXT, source TEXT, agent_enabled INTEGER, config_json TEXT, secret_json TEXT);
      INSERT INTO external_mcp_servers VALUES ('docs','registry',1,'config','secret'), ('local','manual',0,'local','');
    `);
    const installed = () => db.prepare("SELECT * FROM external_mcp_servers ORDER BY id").all();
    const before = installed();
    expect(migrateRetiredDesktopData(db).droppedTables).toEqual([
      "mcp_marketplace_servers", "mcp_marketplace_sync_state",
    ]);
    expect(migrateRetiredDesktopData(db).droppedTables).toEqual([]);
    expect(installed()).toEqual(before);
  } finally {
    db.close();
  }
});

it("retires capture history, references and the thread flag without touching other knowledge data", () => {
  const db = openFixture();
  try {
    db.exec(`
      ALTER TABLE threads ADD COLUMN evolving_knowledge_enabled INTEGER NOT NULL DEFAULT 1 CHECK (evolving_knowledge_enabled IN (0, 1));
      CREATE TABLE knowledge_captures (id TEXT PRIMARY KEY, raw_content TEXT);
      INSERT INTO knowledge_captures VALUES ('c', 'private');
      CREATE TABLE knowledge_attachments (capture_id TEXT REFERENCES knowledge_captures(id), file_path TEXT);
      INSERT INTO knowledge_attachments VALUES ('c', '/attachments/shared.png');
      INSERT INTO micro_app_definitions VALUES ('studio','evolving_knowledge');
      INSERT INTO integration_capability_micro_app_bindings VALUES ('studio-binding','studio');
      INSERT INTO micro_app_provider_configs VALUES ('evolving_knowledge');
      INSERT INTO micro_app_capability_bindings VALUES ('evolving_knowledge');
    `);
    const result = migrateRetiredDesktopData(db);
    expect(result.droppedTables.slice(0, 2)).toEqual(["knowledge_attachments", "knowledge_captures"]);
    expect(db.prepare("SELECT * FROM threads").all()).toEqual([{ id: "keep", title: "Conversation" }]);
    expect(db.prepare("SELECT * FROM knowledge_bases").all()).toEqual([{ id: "keep" }]);
    expect(db.prepare("SELECT id FROM micro_app_definitions WHERE id='studio'").get()).toBeUndefined();
    expect(db.prepare("SELECT id FROM integration_capability_micro_app_bindings").all()).toEqual([{ id: "keep-binding" }]);
    expect(db.prepare("SELECT app FROM micro_app_provider_configs").all()).toEqual([{ app: "tts" }]);
    expect(db.prepare("SELECT micro_app_code FROM micro_app_capability_bindings").all()).toEqual([{ micro_app_code: "image_generation" }]);
    expect(migrateRetiredDesktopData(db).droppedTables).toEqual([]);
  } finally {
    db.close();
  }
});

it("rolls back the capture cleanup if the legacy flag cannot be dropped", () => {
  const db = openFixture();
  try {
    db.exec(`
      CREATE TABLE knowledge_captures (id TEXT PRIMARY KEY);
      INSERT INTO knowledge_captures VALUES ('keep-on-error');
      ALTER TABLE threads ADD COLUMN evolving_knowledge_enabled INTEGER;
      CREATE INDEX custom_flag_index ON threads(evolving_knowledge_enabled);
    `);
    expect(() => migrateRetiredDesktopData(db)).toThrow(/custom_flag_index/);
    expect(db.prepare("SELECT id FROM knowledge_captures").get()).toEqual({ id: "keep-on-error" });
  } finally {
    db.close();
  }
});
