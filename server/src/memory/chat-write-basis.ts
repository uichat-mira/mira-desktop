import { sha256Hex } from "@ui-chat-mira/vector";
import type { MemoryActionStore } from "./versioned-memory.repository.js";

// Creation leaves the deletion barrier intact. An intervening addition can
// change what the owner is agreeing to, even without a literal match.
export function writeBasis(store: MemoryActionStore): string {
  const versions = store.current.map(({ id, version }) => [id, version] as const);
  versions.sort(([a], [b]) => a.localeCompare(b));
  return sha256Hex(JSON.stringify([store.barrier, versions]));
}
