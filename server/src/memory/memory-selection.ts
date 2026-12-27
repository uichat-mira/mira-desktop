import { selectApplicableMemories } from "./memory-applicability.js";
import type {
  MemoryAccessState,
  MemoryContextSnapshot,
  MemoryProjectionState,
  MemoryRecord,
} from "./types.js";

const activeAt = (record: MemoryRecord, now: number) =>
  record.expiresAt === undefined || Date.parse(record.expiresAt) > now;

// Resolve only current versions. A prerequisite cannot satisfy its dependents
// until it is itself grounded. This also excludes unsupported cycles.
export function effectiveMemories(heads: MemoryRecord[], now = Date.now()) {
  const byId = new Map(heads.map((record) => [record.id, record]));
  const live = new Set<string>();
  const waiting = new Map<string, { id: string; remaining: number }[]>();

  for (const record of heads) {
    if (!activeAt(record, now)) continue;
    if (record.support === undefined) {
      live.add(record.id);
      continue;
    }
    for (const group of record.support) {
      if (
        !group.length ||
        !group.every((ref) => ref.version > 0 && byId.get(ref.id)?.version === ref.version)
      )
        continue;
      const pending = { id: record.id, remaining: group.length };
      for (const ref of group) {
        const links = waiting.get(ref.id) ?? [];
        links.push(pending);
        waiting.set(ref.id, links);
      }
    }
  }
  // Set iteration also visits newly grounded conclusions, at most once each.
  for (const id of live) {
    for (const pending of waiting.get(id) ?? []) {
      if (--pending.remaining === 0) live.add(pending.id);
    }
  }
  return heads
    .filter((record) => live.has(record.id))
    .map((record) => {
      if (!record.support) return record;
      // Never hand a still-valid conclusion's invalidated alternatives to retrieval.
      const support = record.support.filter(
        (group) =>
          group.length &&
          group.every((ref) => live.has(ref.id) && byId.get(ref.id)?.version === ref.version),
      );
      return { ...record, support };
    });
}

export function projectMemory(
  settings: MemoryAccessState,
  heads: MemoryRecord[],
  previous: MemoryRecord[],
  now = Date.now(),
): MemoryProjectionState {
  if (!settings.enabled) return { ...settings, current: [], excluded: [], historical: [] };
  const current = effectiveMemories(heads, now);
  const live = new Map(current.map((record) => [record.id, record]));
  return {
    ...settings,
    current,
    excluded: [...previous, ...heads.filter((record) => !live.has(record.id))],
    historical: previous.filter((record) => {
      const head = live.get(record.id);
      return (
        head &&
        !head.support &&
        !record.support &&
        activeAt(record, now) &&
        record.sources.length > 0 &&
        record.content !== head.content
      );
    }),
  };
}

const kindLabels = {
  preference: "偏好",
  fact: "长期事实",
  decision: "决定",
  constraint: "约束",
};
const TOTAL = { count: 40, chars: 6000 };
const RESERVED = { count: 8, chars: 1600 };

export function selectMemoryContext(
  records: MemoryRecord[],
  updatedAt: string | null,
  historical: MemoryRecord[] = [],
  question?: string,
  capacity?: { remaining: number; measure: (line: string) => number },
): MemoryContextSnapshot {
  const recent = [...records].sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  // "As before" can refer to an ordinary task. Historical lookup is
  // independent of selecting the rules that still apply to this turn.
  const applicable = question ? selectApplicableMemories(recent, question) : recent;
  // A conclusion may depend solely on a rule from a different audience.
  const ordered = applicable.length !== recent.length && applicable.some(r => r.support)
    ? effectiveMemories(applicable)
    : applicable;
  const selected = new Set<string>();
  const lines: string[] = [];
  let length = 0;
  let remaining = capacity?.remaining ?? Infinity;

  // A record can contain newlines. Only selection knows where one fact
  // ends and whether a historical version still has its current counterpart.
  function append(line: string, budget: typeof TOTAL) {
    const next = length + line.length + (lines.length ? 1 : 0);
    if (next > budget.chars) return false;
    const cost = capacity?.measure(line) ?? 0;
    if (cost > remaining) return false;
    remaining -= cost;
    lines.push(line);
    length = next;
    return true;
  }

  function fill(candidates: MemoryRecord[], budget: typeof TOTAL) {
    for (const record of candidates) {
      if (lines.length >= budget.count) break;
      if (selected.has(record.id)) continue;
      const label = record.support ? "推算"
        : question && record.learned ? "自动学习偏好，明确约定优先"
        : kindLabels[record.kind];
      const line = `- [${label}] ${record.content}`;
      if (append(line, budget)) selected.add(record.id);
    }
  }
  fill(
    ordered.filter(
      (record) =>
        !record.support &&
        record.sources.length > 0 &&
        (record.kind === "preference" || record.kind === "constraint"),
    ),
    RESERVED,
  );
  // A history question shares the same total budget. Reserve the live rule
  // before the dated evidence so the model can distinguish the two.
  if (historical.length) {
    const requested = new Set(historical.map(record => record.id));
    fill(ordered.filter(record => requested.has(record.id)), TOTAL);
    for (const record of historical) {
      if (!selected.has(record.id) || lines.length >= TOTAL.count) continue;
      const line = `- [历史约定，已失效，仅供回答历史问题 ${record.updatedAt.slice(0, 10)}] ${record.content}`;
      append(line, TOTAL);
    }
  }
  // Use the same eligible set. Filling spare space must not restore excluded rules.
  fill(ordered, TOTAL);
  return { content: lines.join("\n"), updatedAt, recordCount: lines.length };
}
