import { lstatSync } from "node:fs";
import { FileMemoryRepository } from "./file-memory.repository.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { isVersionedMemory, memoryPaths } from "./memory-layout.js";
import { migrateMemoryUser } from "./memory-migration.js";
import { MemoryService, type AudienceResolver } from "./memory.service.js";
import type { MemoryConsolidator } from "./types.js";
import { VersionedMemoryRepository } from "./versioned-memory.repository.js";

export function createMemoryService(
  root: string,
  consolidator: MemoryConsolidator,
  audience?: AudienceResolver,
) {
  const legacy = new FileMemoryRepository(root);
  const versioned = new VersionedMemoryRepository(root, false);
  return new MemoryService(
    (userId) => {
      if (isVersionedMemory(root, userId)) return versioned;
      // Never auto-import a legacy profile or publish a staged/rolled-back DB.
      const paths = memoryPaths(root, userId);
      if (
        lstatSync(paths.legacy, { throwIfNoEntry: false }) ||
        lstatSync(paths.database, { throwIfNoEntry: false })
      )
        return legacy;
      migrateMemoryUser(root, userId);
      return versioned;
    },
    consolidator,
    new FileMemoryTurnLedger(root),
    audience,
    (userId) => migrateMemoryUser(root, userId),
  );
}
