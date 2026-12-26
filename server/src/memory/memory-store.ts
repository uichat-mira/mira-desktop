import { FileMemoryRepository } from "./file-memory.repository.js";
import { FileMemoryTurnLedger } from "./file-memory-turn-ledger.js";
import { isVersionedMemory } from "./memory-layout.js";
import { MemoryService, type AudienceResolver } from "./memory.service.js";
import type { MemoryConsolidator } from "./types.js";
import { VersionedMemoryRepository } from "./versioned-memory.repository.js";

export function createMemoryService(root: string, consolidator: MemoryConsolidator, audience?: AudienceResolver) {
  const legacy = new FileMemoryRepository(root);
  // Until request revocation is live, only explicitly migrated accounts use V2.
  const versioned = new VersionedMemoryRepository(root, false);
  return new MemoryService(
    (userId) => (isVersionedMemory(root, userId) ? versioned : legacy),
    consolidator,
    new FileMemoryTurnLedger(root),
    audience,
  );
}
