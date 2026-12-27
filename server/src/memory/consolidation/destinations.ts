import type { ConsolidationSettings, ConsolidationTargets } from "@ui-chat-mira/core";
import { sha256Hex } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import { embeddingTarget, generationTarget } from "./targets";

type Db = ReturnType<typeof getSqlite>;
const installed = new WeakSet<Db>();

// The binding has no revision, and builtin embeddings have no settings row.
// Invalidate only memory's own stamps on A -> B -> A between two reads.
function observeDestinations(db: Db) {
  if (installed.has(db)) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_destination_epochs (
      owner INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source TEXT NOT NULL, model TEXT NOT NULL,
      epoch TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
      PRIMARY KEY(owner,source,model)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS memory_main_changed AFTER UPDATE ON agent_language_model_bindings
    WHEN OLD.role='main' AND (OLD.provider_id<>NEW.provider_id OR OLD.model_id<>NEW.model_id)
    BEGIN
      DELETE FROM memory_destination_epochs WHERE owner=OLD.user_id AND source='main';
    END;
    CREATE TRIGGER IF NOT EXISTS memory_main_removed AFTER DELETE ON agent_language_model_bindings
    WHEN OLD.role='main'
    BEGIN
      DELETE FROM memory_destination_epochs WHERE owner=OLD.user_id AND source='main';
    END;
    CREATE TRIGGER IF NOT EXISTS memory_catalog_changed AFTER UPDATE OF models_json ON language_model_providers
    WHEN OLD.models_json<>NEW.models_json
    BEGIN
      DELETE FROM memory_destination_epochs WHERE owner=OLD.user_id AND source=OLD.id
        AND model NOT IN (SELECT value->>'$.id' FROM json_each(NEW.models_json));
    END;
    CREATE TRIGGER IF NOT EXISTS memory_local_changed AFTER INSERT ON memory_embedding_settings
    BEGIN
      DELETE FROM memory_destination_epochs WHERE owner=NEW.user_id AND source='builtin';
    END;
  `);
}

function stamp(db: Db, owner: number, source: string, model = "") {
  const current = db.prepare("SELECT epoch FROM memory_destination_epochs WHERE owner=? AND source=? AND model=?")
    .pluck().get(owner, source, model);
  return current ?? db.prepare("INSERT INTO memory_destination_epochs(owner,source,model) VALUES (?,?,?) RETURNING epoch")
    .pluck().get(owner, source, model);
}

export function consolidationTargets(owner: number, model: ConsolidationSettings["model"]): ConsolidationTargets {
  const db = getSqlite();
  const targets = db.transaction(() => {
    const generation = generationTarget(owner, model);
    const embedding = embeddingTarget(owner);
    observeDestinations(db);
    if (generation) {
      const epoch = model ? stamp(db, owner, model.providerId, model.modelId) : stamp(db, owner, "main");
      generation.revision = sha256Hex(generation.revision + epoch);
    }
    if (embedding?.provider === "builtin")
      embedding.revision = sha256Hex(embedding.revision + stamp(db, owner, "builtin"));
    return { generation, embedding };
  })();
  installed.add(db);
  return targets;
}
