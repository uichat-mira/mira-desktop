import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  isMemoryKind,
  parseMemoryDocument,
  parseMemorySource,
  parseMemorySources,
} from "./file-memory.repository.js";
import { normalizeMemory } from "./memory-versions.js";
import type { ConversationMemorySource, MemoryRecord, MemorySource } from "./types.js";

export interface LegacyMemorySnapshot {
  enabled: boolean;
  document: string;
  history: Array<{ id: string; record: MemoryRecord | null; at: string }>;
  processed: ConversationMemorySource[];
  fingerprint: string;
}

function invalid(where: string): never {
  throw new Error("Invalid or inconsistent legacy memory at " + where);
}

function object(value: unknown, where: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(where);
  return value as Record<string, unknown>;
}

function json(text: string, where: string) {
  try {
    return object(JSON.parse(text.trim()), where);
  } catch {
    // A JSON parse error may contain the user's private text.
    invalid(where);
  }
}

function timestamp(value: unknown, where: string) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) invalid(where);
  return value;
}

function sources(value: unknown, where: string) {
  const parsed = value == null ? [] : parseMemorySources(value);
  if (!parsed) invalid(where);
  return parsed;
}

function sourceKey(source: MemorySource) {
  return source.type === "manual"
    ? JSON.stringify([source.operationId])
    : JSON.stringify([source.threadId, source.userMessageId]);
}

function record(value: unknown, where: string): MemoryRecord {
  const item = object(value, where);
  if (
    typeof item.id !== "string" ||
    !item.id.trim() ||
    !isMemoryKind(item.kind) ||
    typeof item.content !== "string" ||
    !item.content.trim()
  )
    invalid(where);
  return {
    id: item.id,
    kind: item.kind,
    content: item.content.trim(),
    createdAt: timestamp(item.createdAt, where),
    updatedAt: timestamp(item.updatedAt, where),
    sources: sources(item.sources, where),
  };
}

function reconcile(current: MemoryRecord | null, other: MemoryRecord, where: string) {
  if (
    !current ||
    current.kind !== other.kind ||
    current.content !== other.content ||
    current.createdAt !== other.createdAt ||
    current.updatedAt !== other.updatedAt
  )
    invalid(where);
  if (!current.sources.length) current.sources = other.sources;
  if (
    other.sources.length &&
    JSON.stringify(current.sources) !== JSON.stringify(other.sources)
  ) {
    invalid(where);
  }
}

// Only used at cutover. The prompt reader truncates large documents and skips malformed blocks.
export function readLegacyMemorySnapshot(userDir: string): LegacyMemorySnapshot {
  const hash = createHash("sha256");
  for (const dir of [userDir, path.join(userDir, ".meta")]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) invalid("user directory");
  }
  function read(name: string) {
    const file = path.join(userDir, name);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) invalid(name);
    const bytes = stat && readFileSync(file);
    hash.update(name + "\0" + (bytes?.length ?? -1) + "\0");
    if (!bytes) return;
    hash.update(bytes);
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  function* lines(name: string) {
    const content = read(".meta/" + name);
    if (!content) return;
    for (const [index, line] of content.split("\n").entries()) {
      if (!line.trim()) continue;
      const where = name + ":" + (index + 1);
      yield { item: json(line, where), where };
    }
  }

  const document = read("MEMORY.md") ?? "";
  const settings = read(".meta/settings.json");
  const enabled = settings === undefined ? true : json(settings, "settings.json").enabled;
  if (typeof enabled !== "boolean") invalid("settings.json");

  const history: LegacyMemorySnapshot["history"] = [];
  const heads = new Map<string, MemoryRecord | null>();
  const processed = new Map<string, ConversationMemorySource>();
  function remember(source: MemorySource, where: string) {
    if (source.type !== "conversation") return;
    if (
      !source.threadId.trim() ||
      !source.userMessageId.trim() ||
      !source.assistantMessageId.trim()
    ) {
      invalid(where);
    }
    processed.set(sourceKey(source), source);
  }
  const retired = new Map<string, Set<string>>();
  function retire(content: string, evidence: MemorySource[]) {
    const text = normalizeMemory(content);
    const keys = retired.get(text) ?? new Set<string>();
    for (const source of evidence) keys.add(sourceKey(source));
    retired.set(text, keys);
  }

  function append(id: string, value: MemoryRecord | null, at: string) {
    heads.set(id, value);
    history.push({ id, record: value, at });
  }

  const events = new Set<string>();
  for (const { item, where } of lines("journal.jsonl")) {
    const action = item.operation;
    if (action !== "create" && action !== "replace" && action !== "delete") invalid(where);
    const at = timestamp(item.committedAt, where);
    const prev = action === "create" ? null : record(item.previous, where);
    const next = action === "delete" ? null : record(item.record, where);
    const key = JSON.stringify([prev, next, at]);
    if (events.has(key)) continue;
    events.add(key);

    const id = prev?.id ?? next?.id ?? invalid(where);
    const head = heads.get(id);
    if (next && next.id !== id) invalid(where);
    if (prev) {
      if (head === undefined) append(id, prev, prev.updatedAt);
      else reconcile(head, prev, where);
    } else if (head !== undefined) {
      invalid(where);
    }
    append(id, next, at);
  }

  for (const { item, where } of lines("tombstones.jsonl")) {
    if (
      typeof item.id !== "string" ||
      !item.id.trim() ||
      typeof item.content !== "string" ||
      !item.content.trim()
    )
      invalid(where);
    const at = timestamp(item.deletedAt, where);
    const evidence = sources(item.sources, where);
    retire(item.content, evidence);
    for (const source of evidence) remember(source, where);
    // V1 wrote tombstones before the journal. A missing final delete entry is recoverable.
    if (heads.get(item.id) !== null) append(item.id, null, at);
  }

  const blocks = parseMemoryDocument(document, { allowMissingSources: true });
  if (
    blocks.length !== document.split("<!-- mira:memory").length - 1 ||
    blocks.length !== document.split("<!-- /mira:memory -->").length - 1
  )
    invalid("MEMORY.md");
  const present = new Set<string>();
  for (const block of blocks) {
    const current = record(block.record, "MEMORY.md");
    const id = current.id;
    if (present.has(id)) invalid("duplicate ID in MEMORY.md");
    present.add(id);
    const head = heads.get(id);
    if (head === undefined) append(id, current, current.updatedAt);
    else if (head === null) {
      // A restored Markdown file must not override either deletion record.
      for (const source of current.sources) remember(source, "MEMORY.md");
    } else reconcile(head, current, "MEMORY.md vs journal.jsonl");
  }
  for (const [id, head] of heads) {
    if (head && !present.has(id)) invalid("missing MEMORY.md record");
  }

  // V1 accumulated all earlier sources on replacement. Attach only new evidence to a revision.
  const inherited = new Map<string, Set<string>>();
  for (const { id, record: value } of history) {
    if (!value) continue;
    if (heads.get(id) !== value) retire(value.content, value.sources);
    const prior = inherited.get(id) ?? new Set<string>();
    value.sources = value.sources.filter((source) => {
      remember(source, "history");
      const key = JSON.stringify(source);
      if (prior.has(key)) return false;
      prior.add(key);
      return true;
    });
    inherited.set(id, prior);
  }

  // A new fact ID or assistant retry does not make an old user message new evidence.
  for (const head of heads.values()) {
    if (!head) continue;
    const old = retired.get(normalizeMemory(head.content));
    if (old && (!head.sources.length || head.sources.some((s) => old.has(sourceKey(s))))) {
      invalid("replayed evidence in MEMORY.md");
    }
  }

  for (const { item, where } of lines("processed-turns.jsonl")) {
    const source = parseMemorySource(item.source);
    if (
      !source ||
      source.type !== "conversation" ||
      item.key !== [source.threadId, source.userMessageId, source.assistantMessageId].join(":")
    )
      invalid(where);
    remember(source, where);
  }
  return {
    enabled,
    document,
    history,
    processed: [...processed.values()],
    fingerprint: hash.digest("hex"),
  };
}
