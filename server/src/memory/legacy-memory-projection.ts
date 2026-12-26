import { statSync } from "node:fs";
import path from "node:path";
import { MAX_SYNC_DOCUMENT_BYTES } from "./file-memory.repository.js";
import { readLegacyMemorySnapshot } from "./legacy-memory-snapshot.js";
import { projectMemory } from "./memory-selection.js";
import { MemoryChangeError, type MemoryAccessState, type MemoryRecord } from "./types.js";

const inputs = [
  "MEMORY.md",
  ".meta/settings.json",
  ".meta/tombstones.jsonl",
  ".meta/journal.jsonl",
  ".meta/processed-turns.jsonl",
];

function signature(directory: string) {
  return inputs
    .map((name) => {
      const status = statSync(path.join(directory, name), {
        throwIfNoEntry: false,
        bigint: true,
      });
      if (!status) return "-";
      if (name === "MEMORY.md" && status.size > MAX_SYNC_DOCUMENT_BYTES) {
        throw new MemoryChangeError("unavailable");
      }
      return [status.ino, status.size, status.mtimeNs, status.ctimeNs].join(":");
    })
    .join("|");
}

// V1 has no version index. Keep a single user's view only while all source
// files match. An inconsistent file set must not reintroduce an old fact.
export class LegacyMemoryProjection {
  private cached?: { key: string; heads: MemoryRecord[]; previous: MemoryRecord[] };

  read(directory: string, state: MemoryAccessState) {
    if (!state.enabled) {
      this.cached = undefined;
      return projectMemory(state, [], []);
    }
    const stamp = signature(directory);
    const key = JSON.stringify([directory, state.access, stamp]);
    if (this.cached?.key !== key) {
      const snapshot = readLegacyMemorySnapshot(directory);
      if (!snapshot.enabled || signature(directory) !== stamp) {
        throw new MemoryChangeError("unavailable");
      }
      const heads = new Map<string, MemoryRecord>();
      const previous: MemoryRecord[] = [];
      for (const { id, record } of snapshot.history) {
        const head = heads.get(id);
        if (head) previous.push(head);
        if (!record) {
          if (!head) throw new MemoryChangeError("unavailable");
          heads.delete(id);
        } else {
          heads.set(id, { ...record, version: (head?.version ?? 0) + 1 });
        }
      }
      this.cached = { key, heads: [...heads.values()], previous };
    }
    return projectMemory(state, this.cached.heads, this.cached.previous);
  }
}
