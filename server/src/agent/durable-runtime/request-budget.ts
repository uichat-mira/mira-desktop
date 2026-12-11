import { defineDoc, GenerationTask, type ConversationId, type Harness, type HookApi, type Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { requestBudgetDecision, validateRequestBudget, type RequestBudgetPolicy } from "../request-budget/policy";

export type RequestBudgetBinding = {
  runId: string;
  requestId: string;
  policy: RequestBudgetPolicy;
};
type RequestBudgetState = {
  binding: RequestBudgetBinding | null;
  admissions: Record<string, true>;
  exhausted?: true;
};

// One native latest-only document per Conversation. Forks never inherit a
// budget counter. The owning Host Session is already isolated per AgentRun.
export const ConversationRequestBudgetDoc = defineDoc<RequestBudgetState>({
  kind: "mira.conversation-request-budget.v1",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ binding: null, admissions: {} }),
  checkpointWhen: () => true,
});

export function sameRequestBudgetBinding(a: RequestBudgetBinding, b: RequestBudgetBinding): boolean {
  return a.runId === b.runId && a.requestId === b.requestId &&
    a.policy.softRequests === b.policy.softRequests &&
    a.policy.reportAt === b.policy.reportAt &&
    a.policy.graceRequests === b.policy.graceRequests;
}

/** Freeze before native submission; idempotent only for the same binding.
 * A missing/changed binding is an error, never a fresh quota on resume. */
export async function bindConversationRequestBudget(tx: Tx, conversationId: ConversationId, binding: RequestBudgetBinding) {
  validateRequestBudget(binding.policy);
  if (!binding.runId.trim() || !binding.requestId.trim()) throw Error("Invalid request budget owner.");
  const doc = await tx.doc(ConversationRequestBudgetDoc, conversationId);
  if (doc.binding) {
    if (!sameRequestBudgetBinding(doc.binding, binding)) throw Error("Conversation request budget binding changed.");
    return;
  }
  if (await tx.submissionByRequest(conversationId, binding.requestId))
    throw Error("Cannot initialize request budget after native admission.");
  doc.binding = {
    runId: binding.runId,
    requestId: binding.requestId,
    policy: { ...binding.policy },
  };
}

/** Account for one native generation request attempt, not tokens, provider
 * SDK retries or successful responses. No dispatch or termination authority.
 * Caller must enforce the returned decision at the actual request boundary;
 * Pi 1.8.0 reports and swallows ordinary Generation hook exceptions. */
export async function admitConversationRequest(
  harness: Harness,
  api: Pick<HookApi, "conversationId" | "taskId">,
  context: Context,
  binding: RequestBudgetBinding,
) {
  return harness.commit(async tx => {
    const task = await tx.task(api.taskId);
    if (!task || task.kind !== GenerationTask.definition.name ||
        task.conversationId !== api.conversationId || task.abortRequested ||
        task.state.status !== "running" || context.abortSignal?.aborted) {
      throw Error("Request budget requires a live native generation.");
    }
    const checkpoint = task.state.checkpoint as { phase?: string; attempt?: number };
    if (checkpoint.phase !== "request" || !Number.isSafeInteger(checkpoint.attempt) || checkpoint.attempt! < 1)
      throw Error("Request budget requires a native request attempt.");
    const doc = await tx.doc(ConversationRequestBudgetDoc, api.conversationId);
    if (!doc.binding || !sameRequestBudgetBinding(doc.binding, binding))
      throw Error("Conversation request budget binding missing or changed.");
    const original = await tx.submissionByRequest(api.conversationId, binding.requestId);
    if (original?.status !== "placed")
      throw Error("Conversation request budget submission is not active.");
    const key = api.taskId + ":" + checkpoint.attempt;
    const decision = requestBudgetDecision(doc.binding.policy, Object.keys(doc.admissions).length);
    if (doc.admissions[key]) return { kind: "duplicate" as const, decision, key };
    if (decision.phase === "exhausted") {
      doc.exhausted = true;
      return { kind: "exhausted" as const, decision, key };
    }
    doc.admissions[key] = true;
    return { kind: "admitted" as const, decision, key };
  }, context);
}
