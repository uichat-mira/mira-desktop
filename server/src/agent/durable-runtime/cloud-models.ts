import {
  lazyStream, type Api, type AssistantMessage, type AssistantMessageEvent,
  type AssistantMessageEventStream, type Context, type Model, type Models, type ModelsRequestTransforms,
} from "pi-ai-durable";
import { assertModelSend, beforeModelSend } from "@/language-models/request-guard";
import type { AgentRun } from "../types";
import type { DurableHostContext } from "./host-context";
import { cloudTurn, localCloudReader } from "./cloud-turn";

// Final text can quote the source verbatim. Only the original local login can
// read it briefly. Neither the reply nor the raw tool result is a chat part.
type Answer = { text: string; expiresAt: number; current: () => boolean };
const answers = new Map<string, Answer>();

export function localCloudAnswer(run: AgentRun, token?: string) {
  const answer = answers.get(run.id);
  if (!answer || !localCloudReader(run, token) || !answer.current() || answer.expiresAt <= Date.now()) return;
  return { text: answer.text, expiresAt: answer.expiresAt };
}

const notice = "本次云服务回答仅在本机短时显示，不写入历史。";
const withheld = "云服务已执行，但未能安全交付结果。请先核对，避免重复操作。";

// Only a complete, plain-text answer reaches the local reader. No provider
// events, errors, tool arguments, reasoning, response handles or signatures
// from this specific request may enter Pi's journal or public stream.
async function* publicAnswer(model: Model<Api>, reply: AssistantMessage | undefined, text: string): AsyncGenerator<AssistantMessageEvent> {
  const message: AssistantMessage = {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), stopReason: "stop", content: [{ type: "text", text }],
    usage: reply?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  yield { type: "start", partial: message };
  yield { type: "done", reason: "stop", message };
}

export function cloudModels(state: DurableHostContext, models: Models): Models {
  const turn = cloudTurn(state);
  if (!turn) return models;
  const { receipts, verify, provider } = turn;

  function guarded(
    model: Model<Api>, context: Context, options: (ModelsRequestTransforms & { signal?: AbortSignal }) | undefined,
    start: (context: Context, guard: ModelsRequestTransforms) => AssistantMessageEventStream,
  ) {
    if (!receipts.size) return start(context, {});
    // Only the next main tool round can redeem its own receipts. A Child or
    // a compaction request cannot inherit them by quoting text from history.
    const matches = new Map<Context["messages"][number], string>();
    for (const message of context.messages) {
      if (message.role !== "toolResult" || message.isError) continue;
      const id = (message.details as { frozenCallId?: string } | undefined)?.frozenCallId;
      const receipt = id && receipts.get(id);
      if (id && receipt && receipt.callId === message.toolCallId && receipt.name === message.toolName &&
          context.messages.some(m => m.role === "system" && m.toolsAdded?.some(t => t.name === receipt.name))) matches.set(message, id);
    }
    if (!matches.size) return start(context, {});
    const byId = new Map([...matches.values()].map(id => [id, receipts.get(id)!]));
    const batch = [...byId.values()];
    for (const id of matches.values()) receipts.delete(id);
    return lazyStream(model, async () => {
      let reply: AssistantMessage | undefined;
      try {
        const tools = new Set(batch.map(r => r.tool));
        const current = () => [...tools].every(tool => tool.current());
        const check = () => {
          options?.signal?.throwIfAborted();
          if (model.provider !== provider || !current() || batch.some(r => Date.now() >= r.expiresAt)) throw Error();
          verify();
        };
        if (matches.size !== batch.length) throw Error();
        for (const tool of tools) await tool.check(check, options?.signal);
        check();
        const messages = context.messages.map(message => {
          if (message.role === "system") return { ...message, toolsAdded: undefined, toolsRemoved: undefined };
          const id = matches.get(message);
          if (!id) return message;
          const receipt = byId.get(id)!;
          return { ...message, content: [{ type: "text" as const, text: receipt.text }] };
        });
        let sent = false;
        const guard = {
          [beforeModelSend]() {
            assertModelSend(options);
            check();
            if (sent) throw Error("Protected request already sent");
            sent = true;
          },
          async transformHeaders(headers) {
            const resolved = options?.transformHeaders ? await options.transformHeaders(headers) : headers;
            check();
            return resolved;
          },
        } satisfies ModelsRequestTransforms & { [beforeModelSend]: () => void };
        const privateRequest = { ...guard, maxRetries: 0, onPayload: undefined, onProviderStreamEvent: undefined, onResponse: undefined };
        reply = await start({ ...context, messages }, privateRequest).result();
        check();
        if (!sent || reply.stopReason !== "stop" || reply.content.some(block => block.type === "toolCall")) throw Error();
        const text = reply.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim();
        if (!text) throw Error();
        const answer = { text, expiresAt: Date.now() + 120000, current };
        answers.set(state.runId, answer);
        const clear = () => {
          if (answers.get(state.runId) === answer) answers.delete(state.runId);
          for (const tool of tools) tool.signal.removeEventListener("abort", clear);
        };
        setTimeout(clear, 120000).unref();
        for (const tool of tools) tool.signal.addEventListener("abort", clear, { once: true });
        return publicAnswer(model, reply, notice);
      } catch {
        return publicAnswer(model, reply, withheld);
      }
    }, undefined, options?.signal);
  }

  const scoped: Models = Object.create(models);
  scoped.stream = (model, context, options) => guarded(model, context, options,
    (request, guard) => models.stream(model, request, Object.assign({}, options, guard)));
  scoped.streamSimple = (model, context, options) => guarded(model, context, options,
    (request, guard) => models.streamSimple(model, request, { ...options, ...guard }));
  return scoped;
}
