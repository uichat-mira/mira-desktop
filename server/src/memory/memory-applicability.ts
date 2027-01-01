import { tokenize } from "@ui-chat-mira/vector";
import type { MemoryRecord } from "./types.js";

// These are turn hints, never persisted scopes or evidence. Absence of an
// audience/day in the user's request does not imply either side of a pair.
const audience = [/内部|对内|\binternal\b/u, /客户(?!端)|对外|\b(?:clients?|customers?|external)\b/u];
const day = [/工作日(?!志|程)|\b(?:weekdays?|workdays?)\b/u, /周末|\bweekends?\b/u];

function side(text: string, [left, right]: RegExp[]) {
  return Number(left.test(text)) - Number(right.test(text));
}

// Require an explicit identifier. Do not guess which words in a phrase like
// "所有项目" refer to a name, or treat a shared prefix as an ID match.
function projectId(text: string) {
  return (
    text.match(/(?:项目|\bproject\s*[:#])\s*([a-z0-9][a-z0-9_.-]*)/u)?.[1] ??
    text.match(/(?<![a-z0-9_.-])([a-z0-9][a-z0-9_.-]*)\s*项目/u)?.[1] ??
    text.match(/项目《([^》]+)》/u)?.[1]
  );
}

const prohibition = /禁止|不得|严禁|不能|不允许|不可|不要把|\b(?:never|must not)\b/u;
const compound = /[,、;。；\n]|同时|然后|以及|并且|先.+再|\b(?:and|then)\b/u;
const negative = /不需要|不要|不用|无需|不必|省略|(?:别|不)(?:再)?(?:附|带|加|放|用)上?/u;
const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

// Use only the target of a simple exception. Mixed instructions remain intact
// for the foreground model, where this turn's instruction takes precedence.
function exceptions(text: string) {
  const keys = new Set<string>();
  for (const clause of text.split(/[,。.!?;；\n]/u)) {
    const match = negative.exec(clause);
    if (!match) continue;
    const rest = clause.slice(match.index + match[0].length).trim();
    if (/^(?:忘|漏|省|删|去掉|取消|忽略|不)/u.test(rest)) continue;
    const object = tokenize(rest).at(-1);
    if (object && object.length > 1) keys.add(object);
  }
  return keys;
}

type Reason = "match" | "fallback" | "unspecified" | "mismatch" | "override";

export function rankMemoryApplicability(ordered: readonly MemoryRecord[], question: string) {
  const query = normalize(question).replace(/["“「‘][^"”」’\n]*["”」’]/gu, " ");
  const target = side(query, audience);
  const when = side(query, day);
  const project = projectId(query);
  const terms = new Set(tokenize(query));
  const omitted = exceptions(query);
  const frequency = new Map<string, number>();

  function exclude(text: string, words: string[]): Reason | undefined {
    // The object of a prohibition is not its audience. Never suppress a
    // prohibition merely because the user didn't mention the protected data.
    if (prohibition.test(text)) return;
    const recipient = side(text, audience);
    if (recipient) {
      if (recipient !== target) return target ? "mismatch" : "unspecified";
      // "Internal tooling" alone is not a request for an internal presentation.
      const label = audience[recipient > 0 ? 0 : 1];
      const task = tokenize(text.replace(label, " "));
      if (!task.some((word) => word.length > 1 && terms.has(word)))
        return "unspecified";
    }
    const schedule = side(text, day);
    if (schedule && schedule !== when) return when ? "mismatch" : "unspecified";
    const id = projectId(text);
    if (id && id !== project) return project ? "mismatch" : "unspecified";
    if (
      omitted.size &&
      !compound.test(text) &&
      !negative.test(text) &&
      words.some((word) => omitted.has(word))
    )
      return "override";
  }

  const rows = ordered.map((record) => {
    const text = normalize(record.content);
    const words = tokenize(text);
    const excluded =
      record.kind === "preference" || record.kind === "constraint" ? exclude(text, words) : undefined;
    const matches = excluded ? [] : words.filter((term) => terms.has(term));
    for (const term of matches) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    return { record, excluded, matches };
  });

  // Repeated boilerplate across a long set of records is weak evidence. Do
  // not merge records that share a term: they can be complementary.
  return rows.map(({ record, excluded, matches }) => ({
    record,
    reason: excluded ?? (matches.length ? "match" : "fallback"),
    score: matches.reduce((score, term) => score + 1 / frequency.get(term)!, 0),
  }));
}

export function selectApplicableMemories(ordered: readonly MemoryRecord[], question: string) {
  if (!question.trim()) return [...ordered];
  return rankMemoryApplicability(ordered, question)
    .filter(({ reason }) => reason === "match" || reason === "fallback")
    .sort(
      (a, b) =>
        Number(b.score > 0) - Number(a.score > 0) ||
        Number(!!a.record.learned) - Number(!!b.record.learned) ||
        b.score - a.score,
    )
    .map(({ record }) => record);
}
