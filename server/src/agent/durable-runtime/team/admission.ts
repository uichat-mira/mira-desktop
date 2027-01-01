import type { ModelRef } from "@earendil-works/pi-durable";
import type { AgentEffort } from "@ui-chat-mira/core/agent-effort";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { threadService } from "@/services/thread.service";
import { agentRunStore } from "../../run-store";
import { createInvocationInputHash } from "../../approval-fingerprint";
import {
  parseGenericTaskDelegationArgs,
  type GenericTaskSpec,
} from "../../delegation/contract";
import { parseHandoff, selectMaterial } from "../../team-context";
import type { DurableHostContext } from "../host-context";
import { enqueueTeam, type Assignment } from "./store";

export function desktopTeam(parent: DurableHostContext) {
  const run = agentRunStore.get(parent.runId);
  return !!(
    run?.runtimeInput?.desktopOrigin &&
    run.assistantMessageId &&
    run.assistantParentId &&
    run.userId === parent.userId &&
    run.threadId === parent.threadId &&
    !parent.channelAccess &&
    !parent.scheduleSource &&
    !parent.memoryScope?.temporary &&
    !parent.memoryScope?.child
  );
}

export const teamPrompt = [
  "Delegation decision before responding: you own delivery. A promise to work later cannot start work. Only a successful background tool receipt enables later delivery.",
  "Use delegate_task for internal Mira teammates. Never use a CLI for native-only work.",
  "For native members who may need missing facts from the user, use mode conversation or task-only (omit mode). They can ask_parent. Blind and selected are text-only.",
  "For separate independent assessments, broad research directions, or work to deliver later, use delegate_task with background=true before replying. The user need not mention agents.",
  "Dispatch the full set in ONE call. Assign the first goal and acceptanceCriteria at top level. Put each remaining independent assignment in parallel (1-2 additional objects with goal and acceptanceCriteria). Use the same handoff for all. For two perspectives on two options, each member assesses BOTH options from one perspective. Never delegate only one part and promise the rest.",
  'Use conversation for public research when web tools are available. For blind opinions send only the original user material via sourceIds, e.g. ["latest"]. Never include another opinion.',
  "Handle simple requests yourself. If the user requests personal handling or no delegation, never delegate. Use foreground delegation for explicit foreground requests or if you need the result immediately.",
  "After background acceptance just acknowledge briefly in the user's language, then end your turn. Never wait, poll, duplicate their work, or claim results yet. Mira will automatically deliver one combined report.",
].join(" ");

export const mixedTeamPrompt =
  "For a mixed team explicitly requesting OpenCode AND native help, use tool_search for forge_cli FIRST. Submit ONE forge_cli call with adapter=opencode, background=true, message for OpenCode, parallel=[{goal,acceptanceCriteria}] for native work, and one shared handoff. Do not submit a second delegate_task for that team. Use native only unless the user explicitly asks for the external expert. Do not substitute a simulated expert if unavailable.";

export function namesOpenCode(text: string) {
  return /(?:^|[^a-z0-9_])open[ -]?code(?![a-z0-9_])/i.test(
    text.normalize("NFKC"),
  );
}

export function teamTasks(first: GenericTaskSpec, args: unknown) {
  const { parallel } = args as { parallel?: unknown };
  if (parallel === undefined) return [first];
  if (!Array.isArray(parallel) || !parallel.length || parallel.length > 2)
    throw Error("Pass one or two additional parallel assignments.");
  return [
    first,
    ...parallel.map((entry) => {
      const parsed = parseGenericTaskDelegationArgs(entry);
      if (!parsed.ok) throw Error(parsed.error);
      return parsed.task;
    }),
  ];
}

export function acceptBackground(
  input: {
    parent: DurableHostContext;
    model: ModelRef;
    thinkingLevel?: AgentEffort;
    maxTurns: number | null;
    parentAllows?: (id: string) => boolean;
    childModel?: { contextWindow: number; maxTokens?: number };
  },
  task: GenericTaskSpec,
  args: unknown,
  callId: string,
  firstExecutor: "native" | "opencode" = "native",
) {
  const { parent, model } = input;
  const run = agentRunStore.get(parent.runId);
  if (
    !desktopTeam(parent) ||
    run?.status !== "running" ||
    !run.assistantMessageId ||
    parent.roleCurrent?.() === false ||
    run.runtimeInput?.nativeModelProvider !== model.provider
  )
    throw Error("Background work requires the original local chat and model.");
  const { userId, threadId, runId } = parent;
  const handoff = parseHandoff(args);
  const mode = handoff?.mode ?? "task";
  const thread = threadService.getThreadById(threadId, userId);
  const end =
    thread?.messages.findIndex(
      (m) => m.id === run.assistantParentId && m.role === "user",
    ) ?? -1;
  if (!thread || thread.temporary || end < 0)
    throw Error("The original chat is unavailable.");
  const material = handoff
    ? selectMaterial(handoff, thread.messages.slice(0, end + 1))
    : "";
  const request = selectMaterial(
    { mode: "blind", sourceIds: ["latest"] },
    thread.messages.slice(0, end + 1),
  );
  const tasks = teamTasks(task, args);
  const size = Math.max(
    ...tasks.map((t) => estimateTextTokens(JSON.stringify({ ...t, material }))),
  );
  const available = input.childModel?.contextWindow;
  if (size > (available ? Math.floor(available * 0.6) : 12000))
    throw Error(
      "Too much material for a background member. Select a smaller set of messages.",
    );
  const reads =
    mode === "conversation" || mode === "task"
      ? ["web_search", "web_fetch"].filter(
          (name) =>
            parent.toolExposure?.eligibleTools?.includes(name) &&
            input.parentAllows?.(name),
        )
      : [];
  const items: Assignment[] = tasks.map((t, index) => ({
    id: createInvocationInputHash(
      index === 0 ? { runId, callId } : { runId, callId, index },
    ),
    ...t,
    executor: index === 0 ? firstExecutor : "native",
    ...(index === 0 && firstExecutor === "opencode" && mode === "conversation"
      ? {
          workspaceRoot:
            threadService.getThreadWorkspaceRoot(threadId, userId) ?? null,
        }
      : {}),
    material,
    mode,
    reads,
  }));
  enqueueTeam({
    userId,
    request,
    model,
    effort: input.thinkingLevel,
    turns: input.maxTurns ?? 8,
    items,
    report: {
      id: runId,
      threadId,
      origin: run.assistantMessageId,
      createdAt: Date.now(),
      phase: "queued",
      revision: 0,
      title: request.replace(/^User: /, "").slice(0, 120),
      members: items.map(({ id, goal, executor }) => ({
        executor,
        id,
        goal,
        mode,
        state: "queued",
      })),
    },
  });
  return {
    output: [
      {
        type: "text" as const,
        text:
          items.length +
          " assignment(s) queued for background execution. Acknowledge briefly and end this turn. Do not wait or repeat. A combined report will arrive automatically.",
      },
    ],
    details: {
      status: "accepted",
      batchId: runId,
      memberIds: items.map((t) => t.id),
      delivery: "automatic",
    },
  };
}
