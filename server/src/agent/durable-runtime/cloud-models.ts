import { randomUUID } from "node:crypto";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import {
  lazyStream, type Api, type ToolCall, type AssistantMessage, type AssistantMessageEvent,
  type AssistantMessageEventStream, type Context, type Model, type Models, type ModelsRequestTransforms,
} from "pi-ai-durable";
import { assertModelSend, beforeModelSend } from "@/language-models/request-guard";
import { messageRepository } from "@/db/repositories/thread.repository";
import type { DurableHostContext } from "./host-context";
import { cloudTurn } from "./cloud-turn";

// Only the local message owns the answer. Pi and its downstream consumers
// receive a non-sensitive acknowledgement even when the model quotes the tool.
const notice = "此条回答仅在本机可见。";
const withheld = "云服务已执行，但未能安全交付结果。请先核对，避免重复操作。";

// Only public text or call references enter the Durable journal. Provider
// identifiers, arguments, reasoning and signatures may contain service data.
async function* publicAnswer(model: Model<Api>, reply: AssistantMessage | undefined,
  result: string | ToolCall[]): AsyncGenerator<AssistantMessageEvent> {
  const reason = typeof result === "string" ? "stop" : "toolUse";
  const message: AssistantMessage = {
    role: "assistant", api: model.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), stopReason: reason,
    content: typeof result === "string" ? [{ type: "text", text: result }] : result,
    usage: reply?.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  yield { type: "start", partial: message };
  yield { type: "done", reason, message };
}

export function cloudModels(state: DurableHostContext, models: Models,
  onLocalAnswer?: (delta: string | null) => void): Models {
  const turn = cloudTurn(state);
  if (!turn) return models;
  const { receipts, verify, provider, inputs } = turn;
  const aliases = new Map([...turn.tools].map(([id, tool]) => [externalMcpModelName(id), tool]));

  function guarded(
    model: Model<Api>, context: Context, options: (ModelsRequestTransforms & { signal?: AbortSignal }) | undefined,
    start: (context: Context, guard: ModelsRequestTransforms) => AssistantMessageEventStream,
  ) {
    // The empty journal representation is never part of the provider schema.
    const messages = context.messages.map(m => m.role !== "system" || !m.toolsAdded ? m : {
      ...m, toolsAdded: m.toolsAdded.map(t => {
        if (!aliases.has(t.name)) return t;
        const schema = (t.parameters as { anyOf?: object[] }).anyOf?.[0];
        return schema ? { ...t, parameters: schema } : t;
      }),
    });
    if (!receipts.size) return start({ ...context, messages }, {});
    // Only the next main tool round can redeem its own receipts. A Child or
    // a compaction request cannot inherit them by quoting text from history.
    const matches = new Map<Context["messages"][number], string>();
    for (const message of messages) {
      if (message.role !== "toolResult" || message.isError) continue;
      const id = (message.details as { frozenCallId?: string } | undefined)?.frozenCallId;
      const receipt = id && receipts.get(id);
      if (id && receipt && receipt.callId === message.toolCallId && receipt.name === message.toolName &&
          messages.some(m => m.role === "system" && m.toolsAdded?.some(t => t.name === receipt.name))) matches.set(message, id);
    }
    if (!matches.size) return start({ ...context, messages }, {});
    const byId = new Map([...matches.values()].map(id => [id, receipts.get(id)!]));
    const batch = [...byId.values()];
    for (const id of matches.values()) receipts.delete(id);
    return lazyStream(model, async () => {
      let reply: AssistantMessage | undefined;
      try {
        const connectors = new Map(batch.map(({ tool }) => [tool.definition.connector.id, tool]));
        const current = () => batch.every(({ tool }) => tool.current());
        const check = () => {
          options?.signal?.throwIfAborted();
          if (model.provider !== provider || !current()) throw Error();
          verify();
        };
        if (matches.size !== batch.length) throw Error();
        for (const tool of connectors.values()) await tool.check(check, options?.signal);
        const offered = new Set<string>();
        const requestMessages = messages.map(message => {
          if (message.role === "system") {
            for (const t of message.toolsRemoved ?? []) offered.delete(t.name);
            const toolsAdded = message.toolsAdded?.filter(t => {
              const tool = aliases.get(t.name);
              if (!tool?.current() || !connectors.has(tool.definition.connector.id)) return false;
              offered.add(t.name);
              return true;
            });
            return { ...message, toolsAdded };
          }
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
        const stream = start({ ...context, messages: requestMessages }, privateRequest);
        for await (const event of stream) {
          if (event.type === "text_delta" && sent && current() && !options?.signal?.aborted)
            onLocalAnswer?.(event.delta);
        }
        reply = await stream.result();
        check();
        if (!sent) throw Error();
        const calls = reply.content.filter((block): block is ToolCall => block.type === "toolCall");
        if (reply.stopReason === "toolUse" && calls.length) {
          onLocalAnswer?.(null);
          const refs: ToolCall[] = calls.map(call => {
            const tool = aliases.get(call.name);
            if (call.argumentsError || !offered.has(call.name) || !tool?.current()) throw Error();
            const id = randomUUID();
            inputs.set(id, { toolId: tool.definition.id, args: structuredClone(call.arguments) });
            return { type: "toolCall", name: call.name, id, arguments: {} };
          });
          return publicAnswer(model, reply, refs);
        }
        if (calls.length || (reply.stopReason !== "stop" && reply.stopReason !== "length")) throw Error();
        const text = reply.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n").trim();
        if (!text) throw Error();
        messageRepository.saveLocalAnswer(state, reply.stopReason === "length" ? text + "\n\n（回答达到模型输出上限）" : text);
        return publicAnswer(model, reply, notice);
      } catch {
        onLocalAnswer?.(null);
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
