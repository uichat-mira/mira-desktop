import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindLanguageModel } from "./pi-runtime.js";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";

type Wire = { url: string; headers: IncomingMessage["headers"]; body: Record<string, unknown> };
let origin: string;
let wire: Wire;
const modelId = "@cf/meta/fixture";
const tool = { name: "lookup", description: "Look up an item", parameters: { type: "object", properties: { x: { type: "number" } }, required: ["x"] } };
const args = '{"x":7}';
const resultMarker = "SYNTHETIC-TOOL-RECEIPT-72";
const usage = { input_tokens: 5, output_tokens: 3, total_tokens: 8 };
const msg = { type: "message", id: "msg_fixture", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
const reasoning = { type: "reasoning", id: "rs_fixture", summary: [{ type: "summary_text", text: "Plan" }], encrypted_content: "opaque-fixture" };
const call = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "lookup", arguments: args, status: "completed" };
function sse(res: ServerResponse, events: object[], named = false) {
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of events) {
    if (named) res.write("event: " + (event as { type: string }).type + "\n");
    res.write("data: " + JSON.stringify(event) + "\n\n");
  }
  if (!named) res.write("data: [DONE]\n\n");
  res.end();
}
const chunk = (delta: object, finish_reason: string | null = null) => ({ id: "chat_fixture", model: modelId, object: "chat.completion.chunk", created: 1, choices: [{ index: 0, delta, finish_reason }] });
const event = (type: string, fields: object = {}) => ({ type, ...fields });
const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
  wire = { url: req.url!, headers: req.headers, body };
  if (req.url?.startsWith("/fail/")) {
    res.writeHead(401, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: "fixture error" } })); return;
  }
  if (req.url?.startsWith("/abort/")) {
    res.writeHead(200, { "Content-Type": "text/event-stream" }); res.flushHeaders(); return;
  }
  if (JSON.stringify(body).includes(resultMarker)) {
    if (req.url === "/custom/v1/chat/completions") {
      sse(res,[chunk({role:"assistant",content:resultMarker}),chunk({},"stop"),{...chunk({}),choices:[],usage:{prompt_tokens:9,completion_tokens:4,total_tokens:13}}]);return;
    }
    if (req.url === "/custom/v1/responses") {
      const answer={...msg,content:[{type:"output_text",text:resultMarker,annotations:[]}]};
      sse(res,[
        event("response.created",{response:{id:"resp_final"}}),
        event("response.output_item.added",{output_index:0,item:{...answer,content:[]}}),
        event("response.output_text.delta",{output_index:0,delta:resultMarker}),
        event("response.output_item.done",{output_index:0,item:answer}),
        event("response.completed",{response:{id:"resp_final",status:"completed",output:[answer],usage:{input_tokens:9,output_tokens:4,total_tokens:13}}}),
      ]);return;
    }
    if(req.url?.split("?")[0]==="/custom/v1/messages"){
      sse(res,[
        event("message_start",{message:{id:"msg_final",type:"message",role:"assistant",model:modelId,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:9,output_tokens:0}}}),
        event("content_block_start",{index:0,content_block:{type:"text",text:""}}),
        event("content_block_delta",{index:0,delta:{type:"text_delta",text:resultMarker}}),
        event("content_block_stop",{index:0}),
        event("message_delta",{delta:{stop_reason:"end_turn",stop_sequence:null},usage:{output_tokens:4}}),
        event("message_stop"),
      ],true);return;
    }
  }
  if (req.url === "/custom/v1/chat/completions") {
    sse(res, [
      chunk({ role: "assistant", reasoning_content: "Plan" }), chunk({ content: "OK" }),
      chunk({ tool_calls: [{ index: 0, id: "call_fixture", type: "function", function: { name: "lookup", arguments: args } }] }),
      chunk({}, "tool_calls"), { ...chunk({}), choices: [], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
    ]); return;
  }
  if (req.url === "/custom/v1/responses") {
    sse(res, [
      event("response.created", { response: { id: "resp_fixture" } }),
      event("response.output_item.added", { output_index: 0, item: { ...reasoning, summary: [] } }),
      event("response.reasoning_summary_text.delta", { output_index: 0, delta: "Plan" }),
      event("response.output_item.done", { output_index: 0, item: reasoning }),
      event("response.output_item.added", { output_index: 1, item: { ...msg, content: [] } }),
      event("response.output_text.delta", { output_index: 1, delta: "OK" }),
      event("response.output_item.done", { output_index: 1, item: msg }),
      event("response.output_item.added", { output_index: 2, item: { ...call, arguments: "" } }),
      event("response.function_call_arguments.delta", { output_index: 2, delta: args }),
      event("response.output_item.done", { output_index: 2, item: call }),
      event("response.completed", { response: { id: "resp_fixture", status: "completed", output: [reasoning, msg, call], usage } }),
    ]); return;
  }
  if (req.url?.split("?")[0] === "/custom/v1/messages") {
    sse(res, [
      event("message_start", { message: { id: "msg_fixture", type: "message", role: "assistant", model: modelId, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } }),
      event("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }),
      event("content_block_delta", { index: 0, delta: { type: "thinking_delta", thinking: "Plan" } }),
      event("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: "opaque-fixture" } }),
      event("content_block_stop", { index: 0 }),
      event("content_block_start", { index: 1, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { index: 1, delta: { type: "text_delta", text: "OK" } }),
      event("content_block_stop", { index: 1 }),
      event("content_block_start", { index: 2, content_block: { type: "tool_use", id: "toolu_fixture", name: "lookup", input: {} } }),
      event("content_block_delta", { index: 2, delta: { type: "input_json_delta", partial_json: args } }),
      event("content_block_stop", { index: 2 }),
      event("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 3 } }),
      event("message_stop"),
    ], true); return;
  }
  res.writeHead(404); res.end();
});
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});
const metadata = { input: ["text"] as ("text" | "image")[], reasoning: false, contextWindow: 8192, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const context = { messages: [{ role: "user" as const, content: "Lookup", timestamp: 1 }], tools: [tool] };
function bind(protocol: LanguageModelProtocol, prefix = "/custom") {
  return bindLanguageModel({ id: "fixture", name: "Fixture", protocol, endpoint: origin + prefix + (protocol === "anthropic-messages" ? "" : "/v1"), apiKey: "fixture-key", hasApiKey: true, models: [{ id: modelId, name: "Fixture" }] }, modelId, metadata);
}
describe("Pi AI native language model transport", () => {
  it.each(["openai-completions", "openai-responses", "anthropic-messages"] as const)("runs %s using its actual native SSE parser", async protocol => {
    const binding = bind(protocol);
    const decisions: unknown[] = [];
    const stream = binding.stream(context, { maxTokens: 64, maxRetries: 0, onDecision: d => decisions.push(d) });
    const types: string[] = [];
    for await (const item of stream) types.push(item.type);
    const result = await stream.result();
    expect(result.errorMessage).toBeUndefined();
    expect(result.stopReason).toBe("toolUse");
    expect(result.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "thinking", thinking: "Plan" }),
      expect.objectContaining({ type: "text", text: "OK" }),
      expect.objectContaining({ type: "toolCall", name: "lookup", arguments: { x: 7 } }),
    ]));
    expect(types).toEqual(expect.arrayContaining(["start", "thinking_delta", "text_delta", "toolcall_delta", "toolcall_end", "done"]));
    expect(result.usage.totalTokens).toBe(8);
    expect(wire.body.model).toBe(modelId);
    expect(decisions).toEqual([expect.objectContaining({ requested: 64, wire: 64, omitted: 0 })]);
    expect(wire.body.max_tokens ?? wire.body.max_completion_tokens ?? wire.body.max_output_tokens).toBe(64);
    expect(wire.body.stream).toBe(true);
    expect(wire.body.tools).toBeDefined();
    if (protocol === "anthropic-messages") expect(wire.headers["x-api-key"]).toBe("fixture-key");
    else expect(wire.headers.authorization).toBe("Bearer fixture-key");
    expect(wire.url.split("?")[0]).toBe(protocol === "openai-completions" ? "/custom/v1/chat/completions" : protocol === "openai-responses" ? "/custom/v1/responses" : "/custom/v1/messages");
    if (protocol !== "openai-completions") expect(result.content.find(part => part.type === "thinking")).toMatchObject({ thinkingSignature: expect.stringContaining("opaque-fixture") });
  });
  it.each(["openai-completions","openai-responses","anthropic-messages"] as const)("replays %s tool results and same-model thinking on the actual protocol",async protocol=>{
    const binding=bind(protocol);
    const first=await binding.stream(context,{maxTokens:64,maxRetries:0}).result();
    expect(first.stopReason).toBe("toolUse");
    const toolCall=first.content.find(part=>part.type==="toolCall");
    expect(toolCall).toBeDefined();
    if(!toolCall)throw Error("Missing fixture call");
    const receipt={role:"toolResult" as const,toolCallId:toolCall.id,toolName:toolCall.name,content:[{type:"text" as const,text:resultMarker}],isError:false,timestamp:2};
    const second=await binding.stream({tools:[tool],messages:[...context.messages,first,receipt]},{maxTokens:64,maxRetries:0}).result();
    expect(second.stopReason).toBe("stop");
    expect(second.content).toEqual(expect.arrayContaining([expect.objectContaining({type:"text",text:resultMarker})]));
    expect(second.usage.totalTokens).toBe(13);
    if(protocol==="openai-completions"){
      expect(wire.body.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({role:"assistant",reasoning_content:"Plan",tool_calls:expect.arrayContaining([expect.objectContaining({id:"call_fixture"})])}),
        expect.objectContaining({role:"tool",tool_call_id:"call_fixture",content:resultMarker}),
      ]));
    }else if(protocol==="openai-responses"){
      expect(wire.body.input).toEqual(expect.arrayContaining([
        expect.objectContaining({type:"reasoning",encrypted_content:"opaque-fixture"}),
        expect.objectContaining({type:"function_call",call_id:"call_fixture"}),
        expect.objectContaining({type:"function_call_output",call_id:"call_fixture",output:resultMarker}),
      ]));
    }else{
      expect(wire.body.messages).toEqual(expect.arrayContaining([
        expect.objectContaining({role:"assistant",content:expect.arrayContaining([expect.objectContaining({type:"thinking",signature:"opaque-fixture"}),expect.objectContaining({type:"tool_use",id:"toolu_fixture"})])}),
        expect.objectContaining({role:"user",content:expect.arrayContaining([expect.objectContaining({type:"tool_result",tool_use_id:"toolu_fixture",content:resultMarker,is_error:false})])}),
      ]));
    }
  });
  it.each(["openai-completions", "openai-responses", "anthropic-messages"] as const)("exposes %s errors and abort without fallback", async protocol => {
    const failed = await bind(protocol, "/fail").stream(context, { maxRetries: 0 }).result();
    expect(failed.stopReason).toBe("error");
    const controller = new AbortController();
    const pending = bind(protocol, "/abort").stream(context, { maxRetries: 0, signal: controller.signal });
    setTimeout(() => controller.abort(), 30);
    expect((await pending.result()).stopReason).toBe("aborted");
  });
});
