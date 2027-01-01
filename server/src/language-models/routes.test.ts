import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { languageModelProviders } from "./repository.js";
import { resolveMainModel } from "./main-model.js";
import languageModelRoutes from "./routes.js";
import { generateThreadTitleFromQuestion } from "@/services/thread-title.service.js";
import { LlmMemoryConsolidator } from "@/memory/llm-memory.consolidator.js";
import { utilityModel } from "./utility-model.js";

const path = "/language-models/providers";
const input = { name: "Custom", endpoint: "https://example.test/custom/api/v1", protocol: "openai-completions", apiKey: "fixture-only-key", models: [{ id: "@cf/meta/model", name: "Model" }] };
let dbPath: string;
let app: FastifyInstance;
let owner: number | null;
let upstream: Server | undefined;
beforeEach(async () => {
  dbPath = createTimestampedTestArtifactPath("db", "language-models", ".sqlite");
  vi.stubEnv("DATABASE_URL", `file:${dbPath}`);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomBytes(32).toString("hex"));
  resetDatabaseClients();
  getSqlite().exec("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES (1), (2);");
  owner = 1;
  app = Fastify();
  app.addHook("preHandler", async request => { if (owner) request.authUser = { id: owner, username: `user-${owner}`, role: "user" }; });
  await app.register(languageModelRoutes);
});
afterEach(async () => {
  await app.close();
  if (upstream) { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream!.close(() => resolve())); upstream = undefined; }
  resetDatabaseClients();
  vi.unstubAllEnvs();
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(dbPath + suffix, { force: true });
});
async function create() {
  const response = await app.inject({ method: "POST", url: path, payload: input });
  expect(response.statusCode).toBe(200);
  expect(response.body).not.toContain(input.apiKey);
  return response.json().data;
}
describe("independent language model configuration", () => {
  it("starts empty, persists across database reopen, and exposes no credential in API responses", async () => {
    expect((await app.inject({ url: path })).json().data).toEqual([]);
    const provider = await create();
    expect(provider).toMatchObject({ name: input.name, endpoint: input.endpoint, protocol: input.protocol, hasApiKey: true, models: input.models });
    expect(provider).not.toHaveProperty("apiKey");
    const stored = getSqlite().prepare("SELECT api_key_encrypted FROM language_model_providers").get() as { api_key_encrypted: string };
    expect(stored.api_key_encrypted).toMatch(/^v1\./);
    expect(stored.api_key_encrypted).not.toContain(input.apiKey);
    resetDatabaseClients();
    expect((await app.inject({ url: path })).json().data).toEqual([provider]);
    expect(languageModelProviders.resolve(1, provider.id).apiKey).toBe(input.apiKey);
    const tables = getSqlite().prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    expect(tables).toEqual([{ name: "users" }, { name: "language_model_providers" }, { name: "agent_language_model_bindings" }]);
  });
  it("isolates accounts and rejects unauthenticated requests", async () => {
    const provider = await create();
    owner = 2;
    expect((await app.inject({ url: path })).json().data).toEqual([]);
    expect((await app.inject({ method: "PUT", url: `${path}/${provider.id}`, payload: input })).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `${path}/${provider.id}` })).statusCode).toBe(404);
    owner = null;
    expect((await app.inject({ url: path })).statusCode).toBe(401);
  });
  it("validates protocol and catalog; updates, preserves, replaces and removes keys explicitly", async () => {
    const provider = await create();
    const url = `${path}/${provider.id}`;
    const { apiKey, ...metadata } = input;
    const put = (payload: unknown) => app.inject({ method: "PUT", url, payload: payload as object });
    expect((await put({ ...metadata, protocol: "ollama" })).statusCode).toBe(400);
    expect((await put({ ...metadata, models: [...input.models, ...input.models] })).statusCode).toBe(400);
    expect((await put({ ...metadata, endpoint: "https://other.example/v1" })).statusCode).toBe(400);
    expect((await put({ ...metadata, protocol: "anthropic-messages" })).statusCode).toBe(400);
    expect((await put({ ...metadata, name: "Renamed", models: [] })).json().data).toMatchObject({ name: "Renamed", hasApiKey: true, models: [] });
    expect(languageModelProviders.resolve(1, provider.id).apiKey).toBe(apiKey);
    expect((await put({ ...metadata, apiKey: "replacement", protocol: "openai-responses" })).statusCode).toBe(200);
    expect(languageModelProviders.resolve(1, provider.id).apiKey).toBe("replacement");
    expect((await put({ ...metadata, apiKey: "", protocol: "anthropic-messages" })).json().data.hasApiKey).toBe(false);
    expect(languageModelProviders.resolve(1, provider.id).apiKey).toBe("");
    expect((await app.inject({ method: "DELETE", url })).statusCode).toBe(200);
    expect((await app.inject({ url: path })).json().data).toEqual([]);
  });
  it("fails closed without a valid secret and rejects malformed ciphertext", async () => {
    const provider = await create();
    const validSecret = process.env.LANGUAGE_MODEL_SETTINGS_SECRET!;
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", "");
    expect((await app.inject({ method: "POST", url: path, payload: input })).statusCode).toBe(503);
    expect(() => languageModelProviders.resolve(1, provider.id)).toThrow(/Secure language model settings/);
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", validSecret);
    getSqlite().prepare("UPDATE language_model_providers SET api_key_encrypted=? WHERE id=?").run("plaintext", provider.id);
    expect(() => languageModelProviders.resolve(1, provider.id)).toThrow(/Secure language model settings/);
  });
  it("uses the Pi Workers AI chat catalog offline only for canonical Workers AI endpoints", async () => {
    const { getBuiltinModels } = await import("pi-ai-durable/providers/all");
    const { workersAiAccount } = await import("@ui-chat-mira/core/language-models");
    const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + "a".repeat(32) + "/ai/v1";
    const provider = languageModelProviders.create(1, { ...input, endpoint, models: [] });
    expect(workersAiAccount({ ...provider, endpoint: endpoint + "/other" })).toBeNull();
    expect(workersAiAccount({ ...provider, protocol: "openai-responses" })).toBeNull();
    expect(workersAiAccount({ ...provider, endpoint: endpoint.replace(".com/", ".com.example/") })).toBeNull();
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected network request"));
    try {
      const response = await app.inject({ method: "POST", url: path + "/" + provider.id + "/discover" });
      expect(response.statusCode).toBe(200);
      const expected = getBuiltinModels("cloudflare-workers-ai").filter(m => m.api === "openai-completions");
      expect(expected.length).toBeGreaterThan(0);
      expect(response.json().data).toEqual(expected.map(({ id, name }) => ({ id, name })));
      expect(network).not.toHaveBeenCalled();
      expect(languageModelProviders.resolve(1, provider.id).models).toEqual([]);
    } finally { network.mockRestore(); }
  });

  it("previews the same Pi capability sources as the saved catalog without persisting draft values",async()=>{
    const model={id:"alias",name:"Relay",piTemplate:"deepseek/deepseek-flash",discovered:{input:["text"]}};
    const saved=languageModelProviders.create(1,{...input,models:[model]});
    const query=async (models:object[])=>app.inject({method:"POST",url:"/language-models/resolve",payload:{endpoint:input.endpoint,protocol:input.protocol,models}});
    const current=(await app.inject({url:path+"?resolved=1"})).json().data[0];
    expect(current.resolved.alias).toMatchObject({vision:true,reasoning:true,sources:{input:"template",reasoning:"template"}});
    expect(current.resolved).toEqual((await query([model])).json().data);
    const changed={...model,input:["text"],reasoning:true,thinkingLevelMap:{minimal:null,low:null,medium:null,high:"strong",max:null,xhigh:null}};
    expect((await query([changed])).json().data.alias).toMatchObject({vision:false,levels:["off","high"],sources:{input:"manual"},thinkingLevelMap:{high:"strong"}});
    expect(languageModelProviders.list(1)[0].models).toEqual(saved.models);
    const update = await app.inject({method:"PUT",url:path+"/"+saved.id,payload:{...input,models:[changed]}});
    expect(update.statusCode).toBe(200);
    expect((await app.inject({url:path+"?resolved=1"})).json().data[0].resolved.alias.levels).toEqual(["off","high"]);
    expect((await app.inject({method:"POST",url:"/language-models/resolve",payload:input})).statusCode).toBe(400);
    for(const thinkingLevelMap of [{off:"off"},{high:""},{medium:"strong",high:"strong"},{invalid:"low"}]){
      expect((await app.inject({method:"POST",url:path,payload:{...input,models:[{...changed,thinkingLevelMap}]}})).statusCode).toBe(400);
    }
    owner=null;
    expect((await query([model])).statusCode).toBe(401);
  });
  it("limits templates to the selected protocol and verifies real PNG pixels without saving a capability",async()=>{
    const templates = (await app.inject({url:"/language-models/templates"})).json().data;
    expect(templates["openai-completions"]).toContain("deepseek/deepseek-flash");
    for(const model of [{piTemplate:"deepseek/deepseek-flash"},{input:["image"]},{reasoning:"no"},{compat:{}}]){
      expect((await app.inject({method:"POST",url:path,payload:{...input,protocol:"anthropic-messages",models:[{...input.models[0],...model}]}})).statusCode).toBe(400);
    }
    let correct = false;
    const sharp = (await import("sharp")).default;
    upstream = createServer(async (req,res)=>{
      const chunks:Buffer[]=[];
      for await(const data of req) chunks.push(Buffer.from(data));
      const request=JSON.parse(Buffer.concat(chunks).toString());
      const url=request.messages[0].content.find((part:{type:string})=>part.type==="image_url").image_url.url;
      const pixels=await sharp(Buffer.from(url.split(",")[1],"base64")).removeAlpha().raw().toBuffer();
      const answer=Array.from({length:6},(_,i)=>{
        const index=3*(480*40+80*i+40);
        const [r,g,b]=pixels.subarray(index,index+3);
        return b?"B":r?g?"Y":"R":"G";
      }).join("");
      res.writeHead(200,{"Content-Type":"text/event-stream"});
      const event={id:"vision",object:"chat.completion.chunk",created:1,model:request.model,choices:[{index:0,delta:{role:"assistant",content:correct?answer:"OK"},finish_reason:"stop"}]};
      res.end("data: "+JSON.stringify(event)+"\n\ndata: [DONE]\n\n");
    });
    await new Promise<void>(resolve=>upstream!.listen(0,"127.0.0.1",resolve));
    const endpoint="http://127.0.0.1:"+(upstream.address() as AddressInfo).port+"/v1";
    const provider=languageModelProviders.create(1,{...input,endpoint});
    const probe=()=>app.inject({method:"POST",url:path+"/"+provider.id+"/test-vision",payload:{modelId:input.models[0].id}});
    expect((await probe()).statusCode).toBe(502);
    correct=true;
    expect((await probe()).statusCode).toBe(200);
    expect(languageModelProviders.list(1)[0].models).toEqual(input.models);
  });

  it("discovers and invokes the saved configuration over HTTP without reading old providers", async () => {
    const seen: { path: string; authorization?: string; model?: string }[] = [];
    const budgets: number[] = [];
    let exhaustBudget = false;
    upstream = createServer(async (req, res) => {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
      seen.push({ path: req.url!, authorization: req.headers.authorization, model: body.model });
      if (req.url === "/prefix/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "@cf/meta/model" }, { id: "new", display_name: "New model", architecture:{input_modalities:["text","image"]}, reasoning:false, context_length:131072,max_output_tokens:65536 }] }));
        return;
      }
      if (req.url === "/prefix/v1/chat/completions") {
        budgets.push(body.max_completion_tokens ?? body.max_tokens);
        const chunk = (delta: object, finish_reason: string | null) => ({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const event of [chunk(exhaustBudget ? { reasoning_content: "Thinking" } : { content: "OK" }, null), chunk({}, exhaustBudget ? "length" : "stop"), { ...chunk({}, null), choices: [], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }]) {
          res.write("data: " + JSON.stringify(event) + "\n\n");
        }
        res.end("data: [DONE]\n\n"); return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>(resolve => upstream!.listen(0, "127.0.0.1", resolve));
    const endpoint = "http://127.0.0.1:" + (upstream.address() as AddressInfo).port + "/prefix/v1";
    const created = await app.inject({ method: "POST", url: path, payload: { ...input, endpoint } });
    expect(created.statusCode).toBe(200);
    const id = created.json().data.id;
    resetDatabaseClients();
    const discovered = await app.inject({ method: "POST", url: path + "/" + id + "/discover" });
    expect(discovered.statusCode).toBe(200);
    expect(discovered.json().data).toEqual([{ id: "@cf/meta/model", name: "@cf/meta/model" }, { id: "new", name: "New model", discovered:{input:["text","image"],reasoning:false,contextWindow:131072,maxTokens:65536} }]);
    expect((await app.inject({ url: path })).json().data[0].models).toEqual(input.models);
    expect((await app.inject({ method: "POST", url: path + "/" + id + "/test", payload: { modelId: "new" } })).statusCode).toBe(400);
    const tested = await app.inject({ method: "POST", url: path + "/" + id + "/test", payload: { modelId: "@cf/meta/model" } });
    expect(tested.statusCode).toBe(200);
    expect(tested.json().data).toEqual({ text: "OK", stopReason: "stop", usage: { input: 4, output: 1, totalTokens: 5 } });
    expect(tested.body).not.toContain(input.apiKey);
    owner = 2;
    expect((await app.inject({ method: "POST", url: path + "/" + id + "/discover" })).statusCode).toBe(404);
    expect(seen).toEqual([{ path: "/prefix/v1/models", authorization: "Bearer fixture-only-key" }, { path: "/prefix/v1/chat/completions", authorization: "Bearer fixture-only-key", model: "@cf/meta/model" }]);
    expect(budgets).toEqual([2048]);
    owner = 1;
    exhaustBudget = true;
    const truncated = await app.inject({ method: "POST", url: path + "/" + id + "/test", payload: { modelId: "@cf/meta/model" } });
    expect(truncated.statusCode).toBe(502);
    expect(truncated.body).toContain("Model reached the test token limit before returning text");

  });
  it("uses Claude root URL and follows its native catalog cursor", async () => {
    const requests: string[] = [];
    upstream = createServer((req, res) => {
      requests.push(req.url!);
      if (req.headers["x-api-key"] !== input.apiKey || req.headers["anthropic-version"] !== "2023-06-01") {
        res.writeHead(401); res.end(); return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/custom/v1/models") res.end(JSON.stringify({ data: [{ id: "claude-one", display_name: "One" }], has_more: true, last_id: "claude-one" }));
      else res.end(JSON.stringify({ data: [{ id: "claude-two" }], has_more: false }));
    });
    await new Promise<void>(resolve => upstream!.listen(0, "127.0.0.1", resolve));
    const endpoint = "http://127.0.0.1:" + (upstream.address() as AddressInfo).port + "/custom";
    const created = await app.inject({ method: "POST", url: path, payload: { ...input, endpoint, protocol: "anthropic-messages" } });
    expect(created.statusCode).toBe(200);
    const result = await app.inject({ method: "POST", url: path + "/" + created.json().data.id + "/discover" });
    expect(result.statusCode).toBe(200);
    expect(result.json().data).toEqual([{ id: "claude-one", name: "One" }, { id: "claude-two", name: "claude-two" }]);
    expect(requests).toEqual(["/custom/v1/models", "/custom/v1/models?after_id=claude-one"]);
  });

  it("resolves the chosen thread model and output sources after settings changes without sending a request", async () => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected model request"));
    try {
      const main = { id: "gpt-5-relay", name: "Main" };
      const alternate = { id: "alternate", name: "Other", discovered: { contextWindow: 32768, maxTokens: 4096 } };
      const manual = { ...alternate, maxTokens: 1024 };
      const provider = languageModelProviders.create(1, { ...input, models: [main, manual] });
      const binding = { providerId: provider.id, modelId: main.id };
      const bind = await app.inject({ method: "PUT", url: "/language-models/bindings/main", payload: { binding } });
      expect(bind.statusCode).toBe(200);
      const original = resolveMainModel(1);
      expect(original.sourceModel).toMatchObject({ id: main.id, contextWindow: 0, maxTokens: 0 });
      expect(original.budget).toMatchObject({
        contextWindow: 0, maxTokens: 0, sources: { contextWindow: "unknown", modelMaxTokens: "unknown" },
        local: { modelContextTokens: 8192, reservedOutputTokens: 1024, estimatedWindow: true, estimatedOutput: true },
      });
      const threadModel = { ...binding, modelId: alternate.id };
      const selected = resolveMainModel(1, { threadModel, maxTokens: 512 });
      expect(selected.sourceModel).toMatchObject({ id: alternate.id, contextWindow: 32768, maxTokens: 512 });
      expect(selected.budget).toMatchObject({
        contextWindow: 32768, modelMaxTokens: 1024, requestedMaxTokens: 512, maxTokens: 512,
        sources: { contextWindow: "discovered", modelMaxTokens: "manual", maxTokens: "request" },
      });
      expect(() => resolveMainModel(1, { threadModel, maxTokens: null })).toThrow(/positive safe integer/);
      for (const model of [alternate, manual]) {
        const update = await app.inject({
          method: "PUT", url: path + "/" + provider.id, payload: { ...input, models: [main, model] },
        });
        expect(update.statusCode).toBe(200);
        const settings = (await app.inject({ url: path + "?resolved=1" })).json().data[0].resolved[model.id];
        const { budget, sourceModel } = resolveMainModel(1, { threadModel, maxTokens: 8192 });
        expect(budget).toMatchObject({
          modelMaxTokens: settings.maxTokens, maxTokens: settings.maxTokens, requestedMaxTokens: 8192,
          sources: { contextWindow: settings.sources.contextWindow, modelMaxTokens: settings.sources.maxTokens,
            maxTokens: settings.sources.maxTokens },
        });
        expect(sourceModel.maxTokens).toBe(model === manual ? 1024 : 4096);
      }
      expect(resolveMainModel(1).budget).toStrictEqual(original.budget);
      expect(network).not.toHaveBeenCalled();
    } finally { network.mockRestore(); }
  });

  it("persists independent main and utility selections without fallback and protects bound models", async () => {
    const bindingPath = "/language-models/bindings";
    expect((await app.inject({ url: bindingPath })).json().data).toEqual({ main: null, utility: null });
    const provider = await create();
    const binding = { providerId: provider.id, modelId: input.models[0].id };
    const put = (role: string, value: unknown) => app.inject({ method: "PUT", url: bindingPath + "/" + role, payload: { binding: value } });
    expect((await put("main", binding)).json().data).toEqual(binding);
    expect((await app.inject({ url: bindingPath })).json().data).toEqual({ main: binding, utility: null });
    expect((await put("utility", binding)).statusCode).toBe(200);
    expect((await put("agentTask", binding)).statusCode).toBe(400);
    expect((await put("utility", { ...binding, modelId: "missing" })).statusCode).toBe(400);
    resetDatabaseClients();
    expect((await app.inject({ url: bindingPath })).json().data).toEqual({ main: binding, utility: binding });
    owner = 2;
    expect((await app.inject({ url: bindingPath })).json().data).toEqual({ main: null, utility: null });
    expect((await put("main", binding)).statusCode).toBe(404);
    owner = 1;
    expect((await app.inject({ method: "DELETE", url: path + "/" + provider.id })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: path + "/" + provider.id, payload: { ...input, models: [] } })).statusCode).toBe(400);
    expect((await put("main", null)).json().data).toBeNull();
    expect((await app.inject({ url: bindingPath })).json().data).toEqual({ main: null, utility: binding });
    expect((await put("utility", null)).json().data).toBeNull();
    expect((await app.inject({ method: "DELETE", url: path + "/" + provider.id })).statusCode).toBe(200);
    owner = null;
    expect((await app.inject({ url: bindingPath })).statusCode).toBe(401);
    expect((await put("main", binding)).statusCode).toBe(401);
  });

  it("uses only the current account's explicitly bound auxiliary model for real text generation", async () => {
    let response = "Auxiliary answer";
    const requests: { model: string; authorization?: string; messages: unknown[]; maxTokens: number }[] = [];
    upstream = createServer(async (req, res) => {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(Buffer.from(part));
      const body = JSON.parse(Buffer.concat(parts).toString());
      requests.push({ model: body.model, authorization: req.headers.authorization, messages: body.messages, maxTokens: body.max_completion_tokens ?? body.max_tokens });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const chunk = (delta: object, finish_reason: string | null) => ({ id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model, choices: [{ index: 0, delta, finish_reason }] });
      res.write("data: " + JSON.stringify(chunk({ content: response }, null)) + "\n\n");
      res.write("data: " + JSON.stringify(chunk({}, "stop")) + "\n\n");
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>(resolve => upstream!.listen(0, "127.0.0.1", resolve));
    const endpoint = "http://127.0.0.1:" + (upstream.address() as AddressInfo).port + "/v1";
    const provider = await app.inject({ method: "POST", url: path, payload: { ...input, endpoint, models: [
      { id: "main", name: "Main", contextWindow: 65536, maxTokens: 8192 },
      { id: "utility", name: "Utility" },
      { id: "small", name: "Small", contextWindow: 8192, maxTokens: 384 },
      { id: "tiny", name: "Tiny", maxTokens: 2 },
    ] } });
    expect(provider.statusCode).toBe(200);
    const id = provider.json().data.id;
    const bind = (role: string, modelId: string) => app.inject({ method: "PUT", url: "/language-models/bindings/" + role, payload: { binding: { providerId: id, modelId } } });
    expect((await bind("main", "main")).statusCode).toBe(200);
    const messages = [{ role: "system" as const, content: "Summarize" }, { role: "user" as const, content: "Input" }];
    await expect(utilityModel.generateText(1, messages, { maxTokens: 2048 })).rejects.toThrow("Auxiliary model is not configured");
    expect(requests).toHaveLength(0);
    expect((await bind("utility", "utility")).statusCode).toBe(200);
    await expect(utilityModel.generateText(2, messages, { maxTokens: 2048 })).rejects.toThrow("Auxiliary model is not configured");
    expect(requests).toHaveLength(0);
    expect(await utilityModel.generateText(1, messages, { maxTokens: 2048 })).toBe("Auxiliary answer");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ model: "utility", authorization: "Bearer fixture-only-key", maxTokens: 2048 });
    expect(requests[0].messages).toEqual(expect.arrayContaining([expect.objectContaining({ content: "Summarize" }), expect.objectContaining({ content: "Input" })]));

    expect((await bind("utility", "small")).statusCode).toBe(200);
    const intro = "A".repeat(2000) + "。";
    const question = intro + "B".repeat(40000) + "！";
    const decisions: unknown[] = [];
    await generateThreadTitleFromQuestion({
      question,
      generateText: (input, units) => utilityModel.generateText(1, input, { task: "title", units, onDecision: d => decisions.push(d) }),
    });
    expect(decisions).toEqual([expect.objectContaining({
      task: "title", defaultTokens: 2048, requested: 2048, modelMaxTokens: 384, override: undefined, wire: 384, omitted: 1,
    })]);
    expect(requests[1]).toMatchObject({ model: "small", maxTokens: 384 });
    expect(JSON.stringify(requests[1].messages)).toContain(intro);
    expect(JSON.stringify(requests[1].messages)).not.toContain("BBBB");
    await utilityModel.generateText(1, messages, { task: "task", maxTokens: 120 });
    expect(requests[2].maxTokens).toBe(120);

    const patch = { operation: "create", kind: "fact", content: "Synthetic", confidence: 0.99, reason: "fixture" };
    response = JSON.stringify({ patches: [patch] });
    const propose = (userText = "Synthetic") => new LlmMemoryConsolidator().propose({
      userId: 1, existing: [], userText, assistantText: "OK",
      source: { type: "conversation", threadId: "t", userMessageId: "u", assistantMessageId: "a" },
    });
    await expect(propose("a".repeat(6001))).resolves.toEqual([]);
    await expect(propose()).resolves.toMatchObject([patch]);
    expect(requests[3].maxTokens).toBe(384);
    await expect(utilityModel.generateText(1, [{ role: "user", content: question }], { task: "evidence" }))
      .rejects.toThrow(/budget/);
    expect((await bind("utility", "tiny")).statusCode).toBe(200);
    await expect(propose()).rejects.toThrow(/budget/);
    expect(requests).toHaveLength(4);
  });

});
