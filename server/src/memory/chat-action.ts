import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { MemoryChatCommand, MemoryChatTarget, MemoryChatView } from "@ui-chat-mira/core";
import type { AgentRunRuntimeInput } from "@/agent/types";
import { getSqlite } from "@/db";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { badRequest, notFound } from "@/utils/route-errors";
import { proposePreferences, preferenceView, type PreferenceProposal } from "./chat-preferences.js";
import { memoryToolInput, relatedSignature, resolveMemoryIntent } from "./chat-intent.js";
import { privateMemoryScope } from "./memory-access.js";
import { effectiveMemories } from "./memory-selection.js";
import { memoryService } from "./runtime.js";
import { writeBasis } from "./chat-write-basis.js";
import { bindPreferenceScope } from "./preference-scope.js";
import { preferenceParticipants } from "./preference-participants.js";
import {
  MemoryChangeError,
  type MemoryRecord,
  type MemoryReceipt,
  type MemoryChange,
  type MemoryKind,
} from "./types.js";
import type { MemoryActionStore } from "./versioned-memory.repository.js";

const address = z
  .object({
    threadId: z.string().min(1).max(128),
    runId: z.string().min(1).max(128),
    taskId: z.number().int().positive(),
    callId: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
const request = z
  .object({
    target: address,
    token: z.string().uuid().optional(),
    choice: z.string().min(1).max(128).optional(),
  })
  .strict();

const unavailable = () => notFound("Memory action unavailable");
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function origin(userId: number, t: MemoryChatTarget, tool: boolean) {
  const db = getSqlite();
  const row = db
    .prepare(
      "SELECT r.status,r.runtime_input_json,r.assistant_message_id,r.assistant_parent_id,u.content FROM agent_runs r " +
        "JOIN threads t ON t.id=r.thread_id AND t.user_id=r.user_id AND t.status='active' AND t.knowledge_base_id IS NULL " +
        "JOIN messages u ON u.id=r.assistant_parent_id AND u.thread_id=t.id AND u.role='user' " +
        "WHERE r.id=? AND r.user_id=? AND r.thread_id=?",
    )
    .get(t.runId, userId, t.threadId) as
    | {
        status: string;
        runtime_input_json: string;
        assistant_message_id: string;
        assistant_parent_id: string;
        content: string;
      }
    | undefined;
  if (
    !row?.runtime_input_json ||
    !row.assistant_message_id ||
    (tool && row.status !== "running")
  )
    throw unavailable();
  const input = JSON.parse(row.runtime_input_json) as AgentRunRuntimeInput;
  const scope = input.memoryScope;
  const last = input.messages?.at(-1);
  if (
    !input.durableCandidate ||
    input.scheduleSource ||
    input.knowledgeBaseId ||
    !privateMemoryScope(scope) ||
    scope.userId !== userId ||
    !scope.access ||
    scope.audience !== privateMemoryAudience(userId, t.threadId, input.channelAccess) ||
    last?.role !== "user" ||
    (last.id && last.id !== row.assistant_parent_id) ||
    last.content !== row.content
  )
    throw unavailable();

  if (
    !tool &&
    !db
      .prepare(
        "SELECT 1 FROM messages m,json_each(m.parts_json) p WHERE m.id=? AND m.thread_id=? AND m.role='assistant' " +
          "AND m.metadata->>'$.agent.runId'=? AND p.value->>'type'='data' AND p.value->>'name'='durable-activity' " +
          "AND p.value->>'$.value.kind'='tool' AND p.value->>'$.value.toolId'='memory' " +
          "AND p.value->>'$.value.status'='completed' AND p.value->>'$.value.parentTaskId' IS NULL " +
          "AND p.value->>'$.value.parentConversationId' IS NULL AND p.value->>'$.value.taskId'=? AND p.value->>'$.value.callId'=?",
      )
      .get(row.assistant_message_id, t.threadId, t.runId, t.taskId, t.callId)
  )
    throw unavailable();
  const source = {
    type: "conversation" as const,
    threadId: t.threadId,
    userMessageId: row.assistant_parent_id,
    assistantMessageId: row.assistant_message_id,
  };
  const participants = preferenceParticipants(userId, input.roleBinding?.name);
  const recent = input.messages.filter((m) => m.role === "assistant" && m.id).map((m) => m.id!);
  return {
    userId,
    source,
    original: row.content,
    desktop: input.desktopOrigin && !input.channelAccess && scope.audience === "desktop"
      ? { roleBinding: input.roleBinding, persona: input.persona }
      : undefined,
    participants,
    evidence: bindPreferenceScope(source.userMessageId, row.content, participants),
    recent,
    binding: hash([source, row.content, scope.access, scope.audience, input.channelAccess]),
    grant: { scope, channelAccess: input.channelAccess, action: "write" as const },
  };
}
type Origin = ReturnType<typeof origin>;
type Choice = { id: string; version: number };
type Interaction = {
  binding: string;
  action: MemoryChatView["action"];
  state: MemoryChatView["state"];
  token: string;
  choices: Choice[];
  selected?: Choice;
  content?: string;
  kind?: MemoryKind;
  writeBasis?: string;
  writeScope?: Origin["evidence"]["scope"];
  receipt?: MemoryReceipt;
  impact?: string;
  changed?: boolean;
  retry?: "commit" | "undo";
};

export function locate(o: Pick<Origin, 'userId'>, item: MemoryRecord): MemoryChatView["source"] {
  for (const source of item.sources) {
    if (source.type === "manual") return { type: "manual" };
    const thread = getSqlite()
      .prepare(
        "SELECT t.title FROM threads t JOIN messages m ON t.id=m.thread_id " +
          "WHERE t.user_id=? AND t.id=? AND t.status='active' AND m.id=? AND m.role='user' " +
          "AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.thread_id=t.id AND r.user_id=t.user_id " +
          "AND r.assistant_parent_id=m.id AND r.assistant_message_id=? AND r.runtime_input_json IS NOT NULL " +
          "AND trim(r.runtime_input_json->>'$.messages[#-1].content') IS NOT trim(m.content))",
      )
      .get(o.userId, source.threadId, source.userMessageId, source.assistantMessageId) as
      | { title: string }
      | undefined;
    if (!thread || privateMemoryAudience(o.userId, source.threadId) !== "desktop") continue;
    return {
      type: "conversation",
      threadId: source.threadId,
      userMessageId: source.userMessageId,
      title: thread.title,
    };
  }
}

const ref = (r: MemoryRecord): Choice => ({ id: r.id, version: r.version! });
function impact(store: MemoryActionStore, item: MemoryRecord) {
  const { current } = store;
  const origins = store.sources(item.id);
  const remaining = new Set(
    effectiveMemories(current.filter((r) => r.id !== item.id)).map((r) => r.id),
  );
  const affected = current.filter((r) => r.id !== item.id && !remaining.has(r.id));
  const retained = current.filter(
    (r) =>
      remaining.has(r.id) &&
      (relatedSignature(item.content, r.content) ||
        r.sources.some(
          (s) =>
            s.type === "conversation" &&
            origins.some(
              (origin) =>
                origin.type === "conversation" &&
                s.threadId === origin.threadId &&
                s.userMessageId === origin.userMessageId,
            ),
        )),
  );
  return { affected, retained, stamp: hash([ref(item), affected.map(ref), retained.map(ref)]) };
}

function interact(
  store: MemoryActionStore,
  o: Origin,
  command: MemoryChatCommand | "invoke",
  token?: string,
  choice?: string,
  raw?: unknown,
): MemoryChatView {
  const stored = store.read();
  let row: Interaction;
  if (stored) {
    const saved = JSON.parse(stored) as Interaction | PreferenceProposal;
    if ("fragments" in saved) return preferenceView(store, o, saved, command, token, choice);
    row = saved;
    if (row.binding !== o.binding) throw unavailable();
  } else {
    if (command !== "invoke") throw unavailable();
    const args = memoryToolInput.safeParse(raw);
    if (!args.success) throw badRequest("Invalid memory command");
    if (args.data.action === "remember" || args.data.action === "correct") {
      // Regeneration cannot renew a previous decision, and a delayed first
      // tool call cannot take a new snapshot after the owner has forgotten.
      if (o.grant.scope.writeBarrier !== store.barrier) {
        const expired = {
          binding: o.binding, action: args.data.action, state: "expired",
          choices: [], token: randomUUID(),
        } satisfies Interaction;
        store.save(JSON.stringify(expired));
        return { state: expired.state, action: expired.action };
      }
      const proposal = proposePreferences(o, store);
      if (proposal) return preferenceView(store, o, proposal, command);
    }
    const plan = resolveMemoryIntent(args.data, o.original, store.current, o.recent, o.evidence);
    if (!plan) {
      const noChange: Interaction = {
        binding: o.binding,
        state: "none",
        action: args.data.action,
        choices: [],
        token: randomUUID(),
      };
      store.save(JSON.stringify(noChange));
      return { state: "none", action: args.data.action };
    }
    const choices = plan.matches.map(ref);
    row = {
      binding: o.binding,
      action: plan.action,
      state: "none",
      choices,
      token: randomUUID(),
      ...("content" in plan && {
        kind: plan.kind, content: plan.content, writeBasis: writeBasis(store), writeScope: o.evidence.scope,
      }),
    };
  }
  const find = (target?: Choice) => target && store.current.find((r) => r.id === target.id);
  const move = (state: Interaction["state"]) => {
    row.state = state;
    row.token = randomUUID();
  };
  const show = (): MemoryChatView => {
    const { state, action, token } = row;
    const item = find(row.selected);
    if (state === "choose" || state === "scope") {
      if (state === "scope" && action === "correct")
        return { state, action, token, content: row.content, previousContent: item!.content };
      return {
        state, action, token, content: state === "scope" ? row.content : undefined,
        choices: row.choices.map((c) => ({ id: c.id, content: find(c)!.content })),
      };
    }
    if (state === "preview" && item) {
      const { affected, retained } = impact(store, item);
      return {
        state,
        action,
        token,
        content: item.content,
        affected: affected.map((r) => r.content),
        retained: retained.map((r) => r.content),
        changed: row.changed,
      };
    }
    if (state === "source" && item) {
      const source = locate(o, item);
      return source ? { state, action, source } : { state: "missing", action };
    }
    if (state === "done" || state === "failed")
      return { state, action, token, retry: row.retry };
    return { state, action };
  };

  const publish = (undo = false) => {
    const item = find(row.selected);
    const operationId = "memory-chat-" + row.token;
    let change: MemoryChange;
    if (undo) change = { action: "undo", receiptId: row.receipt!.receiptId, operationId };
    else if (row.action === "remember")
      change = { action: "create", kind: row.kind!, content: row.content!, operationId };
    else if (item && row.selected) {
      const target = { id: item.id, expectedVersion: row.selected.version, operationId };
      change =
        row.action === "forget"
          ? { ...target, action: "forget" }
          : { ...target, action: "replace", kind: item.kind, content: row.content! };
    } else return move("expired");
    try {
      const receipt = store.publish(change);
      row.receipt = receipt;
      row.retry = undefined;
      move(undo ? "undone" : "done");
    } catch (error) {
      if (error instanceof MemoryChangeError && error.code !== "unavailable")
        return move("expired");
      row.retry = undo ? "undo" : "commit";
      move("failed");
    }
  };
  const select = (item?: MemoryRecord) => {
    row.selected = item && ref(item);
    if (!item && row.action !== "remember") return move("missing");
    if (row.action === "source") return move("source");
    if (row.action === "forget") {
      row.impact = impact(store, item!).stamp;
      return move("preview");
    }
    // Selecting a target never authorizes replacing it. Existing free-text
    // facts have no verified disjoint scope, even when no words match.
    if (row.action === "correct" || row.writeScope !== "shared" || store.current.length) return move("scope");
    publish();
  };
  if (!stored) {
    if (row.action === "remember") select();
    else if (row.choices.length > 1) move("choose");
    else select(find(row.choices[0]));
  } else {
    const item = find(row.selected);
    const choosing = row.state === "choose";
    const undoable = row.state === "done" || (row.state === "failed" && row.retry === "undo");
    const pending =
      row.state === "preview" ||
      row.state === "scope" ||
      row.state === "source" ||
      (row.state === "failed" && !undoable);
    // A pre-upgrade scope/choice/retry is not permission to promote a
    // personal instruction. Preserve completed receipts and their undo.
    if (
      (choosing || pending) &&
      (row.action === "remember" || row.action === "correct") &&
      (o.evidence.scope !== row.writeScope || row.writeBasis !== writeBasis(store))
    ) {
      move("expired");
    } else if (undoable && row.receipt && store.revision(row.receipt.id) !== row.receipt.version) {
      move("expired");
    } else if (choosing && row.choices.some((c) => find(c)?.version !== c.version)) {
      move("expired");
    } else if (pending && row.selected) {
      if (!item) move("expired");
      else if (row.action === "forget" && row.impact !== impact(store, item).stamp) {
        row.changed = true;
        select(item);
      } else if (item.version !== row.selected.version) move("expired");
    }
    // A repeated click or replay may read the current result. It never
    // authorizes the next step (especially a newly calculated preview).
    if (token === row.token) {
      if (command === "cancel" && ["choose", "scope", "preview", "failed"].includes(row.state))
        move("cancelled");
      else if (command === "once" && row.state === "scope") move("none");
      else if (command === "select" && row.state === "choose") {
        const selected = row.choices.find((c) => c.id === choice);
        if (!selected) throw badRequest("Unknown memory choice");
        select(find(selected));
      } else if (command === "apply" && row.state === "scope") publish();
      else if (command === "confirm" && row.state === "preview") publish();
      else if (command === "undo" && row.state === "done") publish(true);
      else if (command === "retry" && row.state === "failed") publish(row.retry === "undo");
    }
  }
  if (!["scope", "choose", "failed"].includes(row.state)) delete row.content;
  const next = JSON.stringify(row);
  if (next !== stored) store.save(next);
  return show();
}

function handle(
  userId: number,
  target: MemoryChatTarget,
  command: MemoryChatCommand | "invoke",
  token?: string,
  choice?: string,
  raw?: unknown,
) {
  let owner: Origin;
  const key = hash([userId, target.threadId, target.runId, target.taskId, target.callId]);
  return memoryService.chatAction(
    userId,
    key,
    () => (owner = origin(userId, target, command === "invoke")),
    (store) => ({
      view: interact(store, owner, command, token, choice, raw),
      scope: owner.evidence.scope,
    }),
  );
}

export async function handleMemoryAction(
  userId: number,
  command: MemoryChatCommand,
  body: unknown,
) {
  const parsed = request.safeParse(body);
  if (
    !parsed.success ||
    (command === "open") !== !parsed.data.token ||
    (command === "select") !== !!parsed.data.choice
  )
    throw badRequest("Invalid memory interaction");
  const { target, token, choice } = parsed.data;
  return (await handle(userId, target, command, token, choice)).view;
}

export async function executeMemoryAction(
  call: MemoryChatTarget & { userId: number },
  args: unknown,
): Promise<string> {
  const { userId, ...target } = call;
  const { view: result, scope } = await handle(
    userId,
    address.parse(target),
    "invoke",
    undefined,
    undefined,
    args,
  );
  if (result.state === "none" && (result.action === "remember" || result.action === "correct")) {
    if (scope === "persona") return "这是人格相处设置，需本人确认目标人格。尚未保存。";
    if (scope === "choose") return "请询问本人仅当前人格、所有人格还是仅这次。尚未保存。";
    if (scope === "mixed") return "请分开核对相处设置和通用要求。尚未保存。";
  }
  switch (result.state) {
    case "preferences":
      return "相处偏好由本人在原回复下逐项核对。不能代替本人选择或承诺已经保存。";
    case "done":
      return result.action === "remember" ? "已记住。" : "已更新。";
    case "choose":
      return "有多个可能的目标，请本人在原回复下选择。尚未变更。";
    case "scope":
      return result.action === "correct"
        ? "请本人在原回复下核对原内容和新内容后确认更新。尚未变更。"
        : "请本人在原回复下确认是否单独新增并保留已有约定。尚未保存。";
    case "preview":
      return "需要本人在原回复下确认忘记。原聊天会保留，尚未变更。";
    case "source":
      return "已在原回复下提供可查看的依据。";
    case "failed":
      return "这次操作未成功，可在原回复下重试。";
    case "missing":
      return "没有找到可用的目标或来源。";
    default:
      return "未更改长期记忆。";
  }
}
