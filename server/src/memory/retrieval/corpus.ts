import { sha256Hex as digest } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { locate } from "../chat-action";
import { memoryAllowed, type MemoryScope } from "../memory-access";
import { asksAboutPast, obsoleteEvidence, projectionVersion } from "../memory-evidence";
import { memoryService } from "../runtime";
import { MemoryChangeError, type MemoryProjectionState } from "../types";
import { memoryModelRevision } from "./model";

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
export type Entry = { evidence: Evidence; stamp: string };
export type Query = {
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

function userMessages(userId: number) {
  const groups = new Map<string, Raw[]>();
  for (const m of getSqlite()
    .prepare(rows + " ORDER BY m.rowid DESC")
    .iterate(userId) as Iterable<Raw>) {
    const group = groups.get(m.threadId) ?? [];
    group.push(m);
    groups.set(m.threadId, group);
  }
  return groups;
}

function appendFragments(result: Entry[], row: Raw, content: string) {
  const threadId = row.threadId;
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

export function recordEntries(userId: number, view: MemoryProjectionState, past: boolean) {
  const result: Entry[] = [];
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
  return result;
}

function collectEntries(input: Query, view: MemoryProjectionState) {
  const { userId } = input.scope;
  const past = asksAboutPast(input.question);
  const result = recordEntries(userId, view, past);
  const managed = new Set<string>();
  for (const record of [...view.current, ...view.excluded]) {
    for (const s of record.sources) if (s.type === "conversation") managed.add(s.userMessageId);
  }
  for (const [threadId, history] of userMessages(userId)) {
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
      appendFragments(result, row, content);
    }
  }
  return result;
}

function recallRevision(view: MemoryProjectionState, grant: string) {
  return digest(grant + projectionVersion(view));
}

export function collectSources(input: Query) {
  const view = read(input);
  const grant = memoryModelRevision(input.scope.userId);
  return { entries: collectEntries(input, view), access: view.access, grant, revision: recallRevision(view, grant) };
}

export function verifyEvidence(
  input: Authority,
  revision: string,
  matches: Omit<Evidence, "text" | "date">[],
) {
  const view = read(input);
  const userId = input.scope.userId;
  if (recallRevision(view, memoryModelRevision(userId)) !== revision) throw new MemoryChangeError("conflict");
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
