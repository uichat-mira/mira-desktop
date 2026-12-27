import { createHash } from "node:crypto";
import { tokenize } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { locate } from "./chat-action";
import { privateVectors, discardVectors } from "./private-vectors";
import { memoryEncoder, memoryModelRevision } from "./memory-encoder";
import { memoryAllowed, type MemoryScope } from "./memory-access";
import { asksAboutPast, obsoleteEvidence, projectionVersion } from "./memory-evidence";
import { memoryService } from "./runtime";
import { MemoryChangeError, type MemoryProjectionState } from "./types";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
type Source =
  | { type: "manual" }
  | { type: "conversation"; threadId: string; userMessageId: string };
export type Evidence = {
  id: string;
  version: number | string;
  date: string;
  text: string;
  period: "current" | "past" | "message";
  source: Source;
};
type Raw = { id: string; threadId: string; content: string; date: string; role: "user" };
type Entry = { evidence: Evidence; stamp: string };
type Query = {
  scope: MemoryScope;
  query: string;
  // Only the host can supply the actual turn and current message ID.
  question: string;
  exclude?: string;
  signal?: AbortSignal;
  authorize?: () => boolean;
};

type Authority = Pick<Query, "scope" | "signal" | "authorize">;

function read(input: Authority) {
  input.signal?.throwIfAborted();
  const { scope } = input;
  if (
    !memoryAllowed(scope, "read", memoryService.accessState(scope.userId)) ||
    !memoryService.hasVersionedStore(scope.userId) ||
    input.authorize?.() === false
  )
    throw new MemoryChangeError("unavailable");
  const view = memoryService.projectionState(scope.userId);
  if (!memoryAllowed(scope, "read", view)) throw new MemoryChangeError("unavailable");
  return view;
}

// Only the host's live user messages. Agent runs, generated answers, titles,
// summaries and attachment/tool parts are deliberately outside the corpus.
const rows =
  "SELECT m.id, m.thread_id threadId, m.content, m.created_at date, m.role " +
  "FROM messages m JOIN threads t ON t.id=m.thread_id WHERE t.user_id=? " +
  "AND t.status='active' AND t.temporary=0 AND t.knowledge_base_id IS NULL AND m.role='user'";
const stamp = (m: Raw) => digest(JSON.stringify([m.threadId, m.id, m.date, m.content]));
const questionLike =
  /[?？]|(?:吗|么|呢|几次|多少|如何|为什么|是不是|是否|还记得|忘掉|忘记|别再记|不要记)|^\s*(?:what|when|why|where|how|forget|did|was|is)\b/iu;

function corpus(input: Query, view: MemoryProjectionState) {
  const { userId } = input.scope;
  const result: Entry[] = [];
  const managed = new Set<string>();
  const groups = new Map<string, Raw[]>();
  const past = asksAboutPast(input.question);
  for (const record of [...view.current, ...view.excluded]) {
    for (const s of record.sources) if (s.type === "conversation") managed.add(s.userMessageId);
  }
  const records = past ? [...view.historical, ...view.current] : view.current;
  for (const record of records) {
    const located = locate({ userId }, record);
    if (!located) continue;
    const source: Source =
      located.type === "manual"
        ? { type: "manual" }
        : {
            type: "conversation",
            threadId: located.threadId,
            userMessageId: located.userMessageId,
          };
    const evidence: Evidence = {
      id: record.id,
      version: record.version!,
      date: record.updatedAt,
      text: record.content,
      period: view.historical.includes(record) ? "past" : "current",
      source,
    };
    result.push({ evidence, stamp: digest(JSON.stringify(evidence)) });
  }
  for (const m of getSqlite()
    .prepare(rows + " ORDER BY m.rowid DESC")
    .iterate(userId) as Iterable<Raw>) {
    const group = groups.get(m.threadId) ?? [];
    group.push(m);
    groups.set(m.threadId, group);
  }
  for (const [threadId, history] of groups) {
    if (privateMemoryAudience(userId, threadId) !== "desktop") continue;
    const hidden = obsoleteEvidence(threadId, view.excluded, history);
    for (const row of history) {
      const content = row.content.trim();
      if (
        !content ||
        row.id === input.exclude ||
        managed.has(row.id) ||
        hidden.omit(row) ||
        questionLike.test(content) ||
        (!past && asksAboutPast(content))
      )
        continue;
      const version = stamp(row);
      // Never split a managed source back into an unredacted quote.
      for (let offset = 0; offset < content.length; offset += 448) {
        const text = content.slice(offset, offset + 500);
        result.push({
          stamp: version,
          evidence: {
            id: row.id,
            version,
            date: row.date,
            text,
            period: "message",
            source: { type: "conversation", threadId, userMessageId: row.id },
          },
        });
        if (offset + 500 >= content.length) break;
      }
    }
  }
  return result;
}

// A disposable, bounded document index. Neither queries nor result lists enter
// the Atlas cache. Identical wording across accounts/epochs has different keys.
type Indexed = { terms: Set<string> };
let documents = new Map<string, Indexed>();
export function discardMemoryIndex() {
  documents.clear();
  discardVectors();
}

function recallRevision(view: MemoryProjectionState, userId: number) {
  return digest(memoryModelRevision(userId) + projectionVersion(view));
}

export function verifyEvidence(
  input: Authority,
  revision: string,
  matches: Omit<Evidence, "text" | "date">[],
) {
  const view = read(input);
  const userId = input.scope.userId;
  if (recallRevision(view, userId) !== revision) throw new MemoryChangeError("conflict");
  const lookup = getSqlite().prepare(rows + " AND m.id=? AND m.thread_id=?");
  for (const item of matches) {
    if (item.period === "message") {
      const s = item.source;
      const row =
        s.type === "conversation" &&
        (lookup.get(userId, s.userMessageId, s.threadId) as Raw | undefined);
      if (
        !row ||
        privateMemoryAudience(userId, row.threadId) !== "desktop" ||
        stamp(row) !== item.version
      )
        throw new MemoryChangeError("conflict");
    } else {
      const record = (item.period === "past" ? view.historical : view.current).find(
        (r) => r.id === item.id && r.version === item.version,
      );
      const origin = record && locate({ userId }, record);
      if (
        !origin ||
        origin.type !== item.source.type ||
        (origin.type === "conversation" &&
          item.source.type === "conversation" &&
          (origin.threadId !== item.source.threadId ||
            origin.userMessageId !== item.source.userMessageId))
      )
        throw new MemoryChangeError("conflict");
    }
  }
}

export async function recall(input: Query) {
  const view = read(input);
  const revision = recallRevision(view, input.scope.userId);
  const encoder = memoryEncoder(input.scope.userId);
  const namespace = [input.scope.userId, view.access, memoryModelRevision(input.scope.userId), encoder?.descriptor.fingerprint].join("/");
  const query = input.query.trim().toLowerCase();
  const terms = tokenize(query).filter(
    (t) =>
      !/^(之前|以前|当时|曾经|什么|多少|怎么|我们|记得|我的|the|and|for|was|is|what|did)$/.test(t),
  );
  const overview =
    /^(?:你|你都)?(?:还)?记得(?:我)?(?:哪些|什么)(?:事|内容)?[？?]?$|^what do you remember(?: about me)?\??$/iu.test(
      query,
    );
  // Keep the leading window through a full scan. Evicting while iterating
  // would cause every term set to miss on the next 2,049-row query.
  const recent = new Map<string, Indexed>();
  const ranked = corpus(input, view).map(({ evidence, stamp }) => {
    const key = digest(JSON.stringify([namespace, stamp, evidence.text]));
    const index = documents.get(key) ?? { terms: new Set(tokenize(evidence.text)) };
    if (recent.size < 2048) recent.set(key, index);
    const overlap = terms.filter((t) => index.terms.has(t)).length;
    const exact =
      (overview && evidence.period === "current") || evidence.text.toLowerCase().includes(query);
    const lexical = exact ? 2 : overlap / Math.max(1, terms.length);
    return { evidence, key, lexical, semantic: 0 };
  });
  documents = recent;
  const validate = (items: Evidence[], scope = input) => {
    verifyEvidence(scope, revision, items);
  };
  let usedVector = false;
  if (encoder && ranked.length) {
    const deadline = AbortSignal.timeout(5000);
    const signal = input.signal ? AbortSignal.any([deadline, input.signal]) : deadline;
    try {
      const [needle] = await encoder.embed([query], signal);
      validate([]);
      const cache = privateVectors(input.scope.userId, namespace);
      cache.prune(new Set(ranked.map((row) => row.key)));
      function similarity(vector: Float32Array) {
        let sum = 0;
        for (let j = 0; j < needle.length; j++) sum += needle[j] * vector[j];
        return sum >= 0.52 ? sum : 0;
      }
      // Validate live evidence before *each* outgoing HTTP request.
      const batchSize = encoder.descriptor.id === "cloudflare" ? 10 : 16;
      const pending: typeof ranked = [];
      for (const row of ranked) {
        const vector = cache.get(row.key);
        if (vector) {
          row.semantic = similarity(vector);
          usedVector = true;
        } else if (pending.length < 128) pending.push(row);
      }
      // A later batch timing out must not hide successfully indexed history.
      for (let i = 0; i < pending.length; i += batchSize) {
        const batch = pending.slice(i, i + batchSize);
        const evidence = batch.map((r) => r.evidence);
        const vectors = await cache.fill(batch.map(r => r.key), async missing => {
          signal.throwIfAborted();
          validate(evidence);
          const fresh = await encoder.embed(missing.map(j => evidence[j].text), signal);
          signal.throwIfAborted();
          validate(evidence);
          return fresh;
        });
        signal.throwIfAborted();
        validate(evidence);
        usedVector = true;
        batch.forEach((row, j) => { row.semantic = similarity(vectors[j]); });
      }
    } catch (error) {
      input.signal?.throwIfAborted();
      if (error instanceof MemoryChangeError) throw error;
      // An unavailable encoder must not disable literal matches.
    }
  }
  const score = (r: (typeof ranked)[number]) => r.lexical + (usedVector ? r.semantic : 0);
  const seen = new Set<string>();
  const matches: Evidence[] = [];
  for (const row of ranked.filter((r) => score(r) > 0).sort((a, b) => score(b) - score(a))) {
    const e = row.evidence;
    const key = JSON.stringify([e.id, e.version]);
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push(e);
    if (matches.length === 8) break;
  }
  validate(matches);
  // Pi releases the tool's signal before dispatching the next generation.
  const check = () => validate(matches, { ...input, signal: undefined });
  return { matches, revision, usedVector, check };
}
