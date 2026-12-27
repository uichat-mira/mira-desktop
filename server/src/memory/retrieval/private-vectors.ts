import { DatabaseSync } from "node:sqlite";

// An unnamed private SQLite database is discarded on close. SQLite may spill
// its pages to temporary storage. Only revision-bound digests and floats go in.
class PrivateVectors {
  private readonly db = new DatabaseSync("");
  private readonly find;
  private readonly put;
  private readonly remove;
  private readonly keys;
  private scans = 0;
  private writing = Promise.resolve();
  constructor(readonly namespace: string) {
    this.db.exec(`
      PRAGMA cache_size=-4096;
      PRAGMA secure_delete=ON;
      CREATE TABLE vectors (id TEXT PRIMARY KEY, vector BLOB NOT NULL) WITHOUT ROWID;
    `);
    this.find = this.db.prepare("SELECT vector FROM vectors WHERE id=?");
    this.put = this.db.prepare("INSERT OR REPLACE INTO vectors VALUES (?,?)");
    this.remove = this.db.prepare("DELETE FROM vectors WHERE id=?");
    this.keys = this.db.prepare("SELECT id FROM vectors");
  }

  get(key: string) {
    const bytes = this.find.get(key)?.vector as Uint8Array | undefined;
    return bytes && new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }

  // Serialize only refills for this owner and grant. A query that was waiting
  // rechecks the keys and sends only gaps left by the preceding batch.
  fill(keys: string[], encode: (missing: number[]) => Promise<Float32Array[]>, validate: () => void) {
    const work = this.writing.then(async () => {
      const vectors = keys.map(key => this.get(key));
      const missing = vectors.flatMap((value, i) => value ? [] : [i]);
      if (missing.length) {
        const fresh = await encode(missing);
        validate();
        missing.forEach((index, i) => {
          const value = fresh[i];
          this.put.run(keys[index], new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
          vectors[index] = value;
        });
      }
      return vectors.map(value => value!);
    });
    this.writing = work.then(() => {}, () => {});
    return work;
  }

  // Eligibility is always decided from live sources. Pruning is only for space.
  prune(rows: readonly { key: string }[]) {
    if (++this.scans % 32) return;
    const live = new Set(rows.map(row => row.key));
    const expired: string[] = [];
    for (const row of this.keys.iterate()) {
      if (!live.has(String(row.id))) expired.push(String(row.id));
    }
    for (const key of expired) this.remove.run(key);
  }

  close() {
    this.db.close();
  }
}

// Keep one active grant per purpose. A subset has no authority to prune
// the full corpus. If grants match, reuse the same vectors and refill queue.
type Indexes = { recall?: PrivateVectors; subset?: PrivateVectors };
const indexes = new Map<number, Indexes>();

export function privateVectors(owner: number, namespace: string, purpose: keyof Indexes = "recall") {
  const pair = indexes.get(owner) ?? {};
  const old = pair[purpose];
  if (old?.namespace === namespace) return old;
  const other = purpose === "recall" ? pair.subset : pair.recall;
  const index = other?.namespace === namespace ? other : new PrivateVectors(namespace);
  if (old !== other) old?.close();
  pair[purpose] = index;
  indexes.set(owner, pair);
  return index;
}

export function discardVectors(owner?: number) {
  if (owner === undefined) {
    for (const key of indexes.keys()) discardVectors(key);
  } else {
    const pair = indexes.get(owner);
    pair?.recall?.close();
    if (pair?.subset !== pair?.recall) pair?.subset?.close();
    indexes.delete(owner);
  }
}
