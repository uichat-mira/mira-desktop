import type { Models, Message } from "pi-ai-durable";
import { defineExtension, configure, GenerationTask, ToolTask, hook, type ConversationId, type Harness, type HookApi, type Tx } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as background, type Context } from "@earendil-works/chord/context";
import { requestBudgetDecision, validateRequestBudget, type RequestBudgetPolicy } from "../request-budget/policy";
import { admitConversationRequest, bindConversationRequestBudget, ConversationRequestBudgetDoc, sameRequestBudgetBinding } from "./request-budget";

/** This adapter is local to a native Session. No tool registry, approval,
 * provider-specific payload, scheduler or cross-conversation quota. */
export function createRequestBudgetRuntime(runId: string, policy: RequestBudgetPolicy, models: Models) {
  validateRequestBudget(policy);
  const frozen = { ...policy };
  let harness: Harness;
  let root: ConversationId;
  const permits = new WeakSet<AbortSignal>();
  const binding = (requestId: string) => ({ runId, requestId, policy: frozen });

  // Hooks are advisory in Pi 1.8.0. The actual stream boundary must consume
  // one live invocation permit, including when a hook is missing or throws.
  const guardedModels = new Proxy(models, {
    get(target, key) {
      if (key === "streamSimple") {
        const stream: Models["streamSimple"] = (model, context, options) => {
          const signal = options?.signal;
          if (!signal || signal.aborted || !permits.delete(signal))
            throw Error("Native generation has no request budget admission.");
          return target.streamSimple(model, context, options);
        };
        return stream;
      }
      // This Session uses only native generation. Compaction and deferred
      // requests have no admission contract here; never silently bypass it.
      if (["stream", "complete", "completeSimple", "streamDeferred", "fetchDeferred", "generateImages", "classify"].includes(String(key)))
        return () => { throw Error("Model operation has no native request budget admission."); };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  async function expected(id: ConversationId, context: Context) {
    if (id === root) return binding(runId);
    const child = await harness.commit(tx => tx.conversation(id), context);
    if (!child?.owner || child.owner.conversationId !== root || child.parent)
      throw Error("Request budget requires an owned native Child.");
    return binding("delegate:" + child.owner.taskId);
  }
  async function state(id: ConversationId, context: Context) {
    const owner = await expected(id, context);
    const doc = await harness.snapshot(ConversationRequestBudgetDoc, id, context);
    if (!doc?.binding || !sameRequestBudgetBinding(doc.binding, owner))
      throw Error("Native request budget binding missing or changed.");
    return doc;
  }
  async function abortGeneration(api: HookApi, context: Context): Promise<never> {
    const signal = context.abortSignal;
    if (!signal) throw Error("Native generation signal missing.");
    // Native abort waits for the current invocation. Wait for the committed
    // abort mark's signal, never for that invocation's own join.
    let resolve!: () => void;
    const stopped = new Promise<void>(r => { resolve = r; });
    signal.addEventListener("abort", resolve, { once: true });
    if (signal.aborted) resolve();
    try {
      await Promise.race([stopped, harness.abortTask(api.taskId, background)]);
      signal.throwIfAborted();
      throw Error("Native generation abort was not signalled.");
    } finally { signal.removeEventListener("abort", resolve); }
  }

  const extension = defineExtension({
    name: "mira.request-budget",
    hooks: [
      hook(GenerationTask, {
        async beforeRequest(request, api, context) {
          const owner = await expected(api.conversationId, context);
          const result = await admitConversationRequest(harness, api, context, owner);
          if (result.kind === "exhausted") return abortGeneration(api, context);
          if (result.kind !== "admitted") throw Error("Duplicate native request admission.");
          const { phase, remaining } = result.decision;
          let messages: readonly Message[] = request.messages;
          if (phase === "report") {
            // Persist the native tool filter too. The current attempt was
            // prepared earlier, so strip its request-only offered tools.
            await harness.commit(tx => configure(tx, api.conversationId, { modelTools: [] }), context);
            const names = new Set(request.messages.flatMap(m => m.role === "system" ? (m.toolsAdded ?? []).map(t => t.name) : []));
            messages = [...messages, {
              role: "system", timestamp: api.now(),
              content: "Execution budget: report phase. No new tool calls or delegation. Return the useful results already obtained, identify unfinished work and uncertain effects, and finish. Remaining report requests including this one: " + remaining + ".",
              toolsRemoved: [...names].map(name => ({ name })),
            }];
          } else if (phase === "remind") {
            messages = [...messages, {
              role: "system", timestamp: api.now(),
              content: "Execution budget: soft limit reached. Prioritize finishing the task and returning useful results; avoid unnecessary repeated work. Requests remaining until the report phase, including this one: " + (frozen.reportAt - result.decision.used) + ".",
            }];
          }
          const signal = context.abortSignal;
          if (!signal || signal.aborted) throw Error("Native request ended before dispatch.");
          permits.add(signal);
          return messages === request.messages ? undefined : { messages };
        },
        async afterTools(_assistant, _results, api, context) {
          const doc = await state(api.conversationId, context);
          const next = requestBudgetDecision(frozen, Object.keys(doc.admissions).length);
          if (next.phase === "report" || next.phase === "exhausted")
            await harness.commit(tx => configure(tx, api.conversationId, { modelTools: [] }), context);
          return undefined;
        },
      }),
      hook(ToolTask, {
        async beforeTool(_call, api, context) {
          const doc = await state(api.conversationId, context);
          // Count includes the request that produced this tool call. The
          // last normal/soft request may still execute its authorized tools.
          if (Object.keys(doc.admissions).length > frozen.reportAt)
            return { block: "Report phase: no new tool calls." };
          return undefined;
        },
      }),
    ],
  });
  return {
    extension, models: guardedModels,
    attach(session: Harness, rootId: ConversationId) { harness = session; root = rootId; },
    bind(tx: Tx, id: ConversationId, requestId: string) {
      return bindConversationRequestBudget(tx, id, binding(requestId));
    },
    async verify(id: ConversationId, context: Context) {
      await state(id, context);
      const agent = await (await harness.conversation(id, context))?.agent(context);
      if (!agent?.extensions.some(ext => ext.name === extension.name))
        throw Error("Native request budget extension missing.");
    },
    async exhausted(id: ConversationId, context: Context) {
      return (await state(id, context)).exhausted === true;
    },
  };
}
export type NativeRequestBudgetRuntime = ReturnType<typeof createRequestBudgetRuntime>;
