import { legacyExtensionToken } from "@/test-support/legacy-extension-token.js";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db.js";
import { sendRouteError } from "@/utils/route-errors.js";
import { AtlasHost, atlasDatabasePath } from "./host.js";
import { createAtlasBuiltin } from "./builtin.js";
import * as authority from "@/services/chujie-observation.service.js";
import { getToolImplementation, listToolDefinitions } from "@/harness/registry.js";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { getHarnessLlmContentText, projectHarnessContentForLlm } from "@/harness/llm-content";
import { toolPageBudget } from "@/tools/core/model-page";
import { builtinBinding, builtinSources, eligibleBuiltins } from "../mcp/builtin.js";
import type { ToolInvocationContext } from "../tools/core/definitions.js";
import { AtlasModelSettings } from "./model-config.js";
import { registerAtlasModelRoutes } from "./model-routes.js";

const root = path.resolve(import.meta.dirname, "../../../.test-artifact/atlas-model");
const cleanup: Array<() => void | Promise<void>> = [];
let dir: string;
let credential: string;
const config = (allowCloudTextEgress = false) => ({
  provider: "cloudflare", endpoint: "a".repeat(32), model: "@cf/baai/bge-m3",
  dimensions: 4, credential, allowCloudTextEgress,
});
const wire = vi.fn<typeof fetch>();
const toolContext = (args: Record<string, unknown>): ToolInvocationContext => ({
  invocationId: "synthetic-atlas", userId: 1, threadId: "t", args, signal: new AbortController().signal,
  pushEvent() {}, addArtifact: artifact => ({ ...artifact, id: "test-artifact" }),
  trace: { startSpan: () => ({ spanId: "atlas", end() {} }) },
});
function responseFor(init?: { body?: unknown }) {
  const body = JSON.parse(String(init?.body)) as { text?: string[]; input?: string[] };
  const vectors = (body.text ?? body.input ?? []).map(() => [1, 0, 0, 0]);
  return Response.json(body.text ? { success: true, result: { data: vectors } }
    : { data: vectors.map((embedding, index) => ({ embedding, index })) });
}
async function setup() {
  const host = new AtlasHost(atlasDatabasePath(dir), () => {});
  host.start(null);
  const settings = new AtlasModelSettings(host);
  cleanup.unshift(async () => { await settings.close(); await host.close(); });
  await settings.restore();
  return { host, settings };
}
const seed = async (host: AtlasHost, content = "Synthetic source for embedding") =>
  host.mutate(r => {
    r.manager.createCollection({ id: "c", name: "Synthetic" });
    return r.manager.importDocument({ id: "d", collectionId: "c", title: "Synthetic", content, mediaType: "text/plain" });
  });

beforeEach(() => {
  resetDatabaseClients();
  mkdirSync(root, { recursive: true });
  dir = mkdtempSync(path.join(root, "case-"));
  credential = randomBytes(24).toString("hex");
  vi.stubEnv("DATABASE_URL", "file:" + path.join(dir, "settings.sqlite"));
  vi.stubEnv("SETTINGS_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("SEED_ADMIN_USERNAME", "atlas-test");
  vi.stubEnv("SEED_ADMIN_PASSWORD", randomUUID());
  wire.mockReset();
  wire.mockImplementation(async (_url, init) => responseFor(init));
  vi.stubGlobal("fetch", wire);
});
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
  resetDatabaseClients();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("Atlas dedicated model settings", () => {
  it("indexes locally without egress, reopens unchanged, and requires a fresh cloud grant", async () => {
    const { settings, host } = await setup();
    expect(settings.view().status).toBe("unconfigured");
    await seed(host, "演示时首选深色投影主题");
    await expect(settings.save({ provider: "builtin", allowCloudTextEgress: true })).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    const view = await settings.save({ provider: "builtin" });
    expect(view.config).toMatchObject({ dimensions: 512, hasCredential: false, allowCloudTextEgress: false });
    await host.idle();
    expect(await settings.testConnection()).toMatchObject({ ok: true, dimensions: 512 });
    expect(await host.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(1);
    const hits = await host.access(r => r.reader.search({ query: "投影主题" }));
    expect(JSON.stringify(hits)).toContain('"documentId":"d"');
    await settings.close();
    await host.close();
    const reopened = await setup();
    expect(reopened.settings.view()).toEqual(view);
    expect(reopened.settings.verified).toBe(true);
    expect((await reopened.settings.save(config(false))).status).toBe("authorization-required");
    await reopened.host.idle();
    expect(wire).not.toHaveBeenCalled();
    await reopened.settings.save(config(true));
    await reopened.host.idle();
    expect(wire).toHaveBeenCalled();
    expect(await reopened.host.access(r => r.store.getDocument("d")?.content)).toContain("投影");
  }, 20000);

  it("delivers bounded cited MCP pages, then rejects a cursor from an edited source", async () => {
    const { host, settings } = await setup();
    const service = createAtlasBuiltin(host, settings);
    cleanup.unshift(() => service.stop());
    vi.spyOn(authority, "currentLocalChatSession").mockReturnValue({ profileId: "local", userId: 1, threadId: "t" });
    await service.start();
    await settings.save(config(true));
    await host.idle();
    await settings.testConnection();
    const source = ("Synthetic 😀" + '"\\\t' + "段落\n").repeat(480) + "terminal";
    await seed(host, source);
    await host.idle();
    await service.update("local", true);
    const id = "mcp:builtin~atlas:tool:atlas_read";
    const read = getToolImplementation(id)!;
    const budget = 460;
    const initial = { document_id: "d", max_chars: 12000 };
    let args: Record<string, unknown> = initial;
    let firstNext: Record<string, unknown> | undefined;
    let received = "";
    wire.mockClear();
    for (let i = 0; i < 36; i++) {
      const result = await toolPageBudget.run({ tokens: budget }, () => read.execute(toolContext(args)));
      const projected = projectHarnessContentForLlm(result.content);
      expect(projected?.truncated).toBe(false);
      const text = getHarnessLlmContentText(projected);
      expect(estimateTextTokens(text)).toBeLessThanOrEqual(budget);
      const page = JSON.parse(text);
      const startOffset = received.length;
      received += page.content;
      expect(page.content).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
      expect(builtinSources(id, text)).toEqual([{ documentId: "d", version: 1, startOffset, endOffset: received.length }]);
      if (!page.truncated) break;
      args = page.continuation.arguments;
      expect(args).toMatchObject({ document_id: "d", document_version: 1, start_offset: received.length });
      firstNext ??= args;
    }
    expect(received).toBe(source);
    expect(firstNext).toBeDefined();
    expect(wire).not.toHaveBeenCalled();
    await host.mutate(runtime => runtime.manager.editDocument("d", { content: "replacement" }));
    const stale = await toolPageBudget.run({ tokens: budget }, () => read.execute(toolContext(firstNext!)));
    expect(stale.isError).toBe(true);
    expect(stale.content?.[0]).toMatchObject({ type: "text", text: expect.stringContaining("SOURCE_CHANGED") });
  }, 15000);

  it("negotiates Pi MCP, gates all tools, revokes old handles and recovers without billing probes", async () => {
    const { host, settings } = await setup();
    const service = createAtlasBuiltin(host, settings);
    cleanup.unshift(() => service.stop());
    const profile = "local";
    const session = vi.spyOn(authority, "currentLocalChatSession").mockReturnValue({ profileId: profile, userId: 1, threadId: "t" });
    await service.start();
    expect(service.view(profile)).toEqual({ state: "model", agentEnabled: false });
    await settings.save(config(true));
    await host.idle();
    expect((await service.update(profile)).state).toBe("unverified");
    expect(wire).not.toHaveBeenCalled();
    await settings.testConnection();
    expect(service.view(profile).state).toBe("empty");
    await seed(host);
    await host.idle();
    await service.update(profile);
    expect(service.view(profile).state).toBe("ready");
    expect(eligibleBuiltins()).toHaveLength(0);
    wire.mockClear();
    await service.update(profile, true);
    expect(eligibleBuiltins()).toHaveLength(3);
    expect(wire).not.toHaveBeenCalled();
    const id = "mcp:builtin~atlas:tool:atlas_search";
    const binding = builtinBinding(id);
    const tool = getToolImplementation(id)!;
    const ctx = toolContext({ query: "Synthetic" });
    const result = await tool.execute(ctx);
    expect(result.content).toHaveLength(1);
    expect(result.content?.[0]).toMatchObject({type:"text", text:expect.stringContaining('"documentVersion":1')});
    const block = result.content?.[0];
    if (block?.type !== "text" || typeof block.text !== "string") throw Error("Expected Atlas text result");
    const response = JSON.parse(block.text);
    expect(response).not.toHaveProperty("meta");
    expect(response.results[0]).toMatchObject({
      documentId: "d", documentVersion: 1, chunkId: expect.any(String),
      startOffset: 0, endOffset: expect.any(Number), score: expect.any(Number),
    });
    expect(response.results[0]).not.toHaveProperty("ranks");
    expect(wire).toHaveBeenCalledTimes(1);
    const read = getToolImplementation("mcp:builtin~atlas:tool:atlas_read")!;
    const stale = await read.execute({...ctx,args:{document_id:"d",document_version:2}});
    expect(stale.isError).toBe(true);
    expect(service.view(profile).state).toBe("ready");
    session.mockReturnValue(undefined);
    expect(eligibleBuiltins()).toHaveLength(0);
    await expect(tool.execute(ctx)).rejects.toThrow();
    session.mockReturnValue({profileId:profile,userId:1,threadId:"t"});
    await expect(tool.execute({...ctx,threadId:"other"})).rejects.toThrow();
    const pending = service.update(profile,false);
    expect(builtinBinding(id)).toBeUndefined();
    await pending;
    await service.update(profile,true);
    expect(builtinBinding(id)).not.toEqual(binding);
    await expect(tool.execute(ctx)).rejects.toThrow();
    expect(wire).toHaveBeenCalledTimes(1);
    expect(listToolDefinitions().filter(d=>d.id.startsWith("mcp:builtin~"))).toHaveLength(3);
    wire.mockResolvedValueOnce(Response.json({}, {status:401}));
    await expect(getToolImplementation(id)!.execute({...ctx,args:{query:"uncached"}})).rejects.toThrow();
    expect(eligibleBuiltins()).toHaveLength(0);
    expect((await service.update(profile)).state).toBe("unverified");
    await settings.testConnection();
    expect(eligibleBuiltins()).toHaveLength(3);
    const change = settings.save(config(false));
    await change;
    expect(eligibleBuiltins()).toHaveLength(0);
    await service.stop();
    expect(getToolImplementation(id)).toBeUndefined();
  }, 20000);
  it("stores only authenticated ciphertext, denies egress by default, and retains originals", async () => {
    const { host, settings } = await setup();
    await seed(host);
    const result = await settings.save(config(false));
    expect(result.status).toBe("authorization-required");
    expect(result.changing).toBe(false);
    expect(result.config?.hasCredential).toBe(true);
    expect(JSON.stringify(result)).not.toContain(credential);
    const {sealed} = getSqlite().prepare("SELECT sealed FROM atlas_model_settings").get() as {sealed:string};
    expect(sealed).toMatch(/^v1\./);
    expect(sealed).not.toContain(credential);
    await expect(settings.testConnection()).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
    await expect(host.access(r => r.reader.search({query:"Synthetic"}))).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
    expect(await host.access(r => r.store.getDocument("d")?.content)).toContain("Synthetic");
    expect(wire).not.toHaveBeenCalled();
  });
  it("authorizes the configured Cloudflare endpoint and automatically indexes through real Durable", async () => {
    const { host, settings } = await setup();
    await seed(host);
    await settings.save(config(true));
    expect(settings.view().providerFingerprint).toBe("atlas/cloudflare/@cf/baai/bge-m3/d4/v1/sentence-window-v1");
    await host.idle();
    expect(await host.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(1);
    expect(wire).toHaveBeenCalled();
    const [url, init] = wire.mock.calls[0];
    expect(String(url)).toContain("https://api.cloudflare.com/client/v4/accounts/" + "a".repeat(32));
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + credential);
    wire.mockClear();
    expect(await settings.testConnection()).toMatchObject({ok:true,dimensions:4});
    expect(JSON.parse(String(wire.mock.calls[0][1]?.body)).text).toEqual(["Atlas embedding connection test."]);
    expect(JSON.stringify(settings.view())).not.toContain(credential);
    await settings.close();
    await host.close();
    wire.mockClear();
    const reopened = await setup();
    await reopened.host.idle();
    expect(reopened.settings.view().status).toBe("configured");
    expect(reopened.settings.verified).toBe(true);
    expect(wire).not.toHaveBeenCalled();
    expect(await reopened.host.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(1);
  }, 20000);
  it("revokes during a multi-batch request, blocks later batches and resumes queued updates only after consent", async () => {
    const { host, settings } = await setup();
    await settings.save(config(true));
    await host.idle();
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    wire.mockClear();
    wire.mockImplementationOnce(async (_url, init) => {
      entered();
      await new Promise<void>((_, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason);
        else init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once:true });
      });
      return responseFor(init);
    });
    await seed(host, Array.from({length:120}, (_, i) => "Synthetic sentence " + i + ". ".repeat(40)).join(" "));
    await started;
    const {credential: _omitted, ...revoked} = config(false);
    await settings.save(revoked);
    await host.idle();
    expect(wire).toHaveBeenCalledTimes(1);
    expect(settings.view().status).toBe("authorization-required");
    await host.mutate(r => r.manager.editDocument("d",{content:"New source while unauthorized"}));
    await host.idle();
    expect(wire).toHaveBeenCalledTimes(1);
    await settings.save({...revoked,allowCloudTextEgress:true});
    await host.idle();
    expect(await host.access(r=>r.store.getActiveGeneration()?.documentVersions.d)).toBe(2);
  }, 20000);
  it.each(["development", undefined])("reopens with the shared Desktop dev key (NODE_ENV=%s)", async mode => {
    vi.stubEnv("NODE_ENV", mode);
    vi.stubEnv("UI_CHAT_CLOUD_IPC_CHILD", "1");
    vi.stubEnv("SETTINGS_SECRET", undefined);
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomBytes(32).toString("hex"));
    const { host, settings } = await setup();
    expect(settings.view().storageAvailable).toBe(true);
    await settings.save(config(false));
    await settings.close();
    await host.close();
    const reopened = await setup();
    expect(reopened.settings.view().config?.hasCredential).toBe(true);
    expect(process.env.SETTINGS_SECRET).toBeUndefined();
    expect(wire).not.toHaveBeenCalled();
  });
  it("keeps explicit Atlas keys authoritative and requires one in production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomBytes(32).toString("hex"));
    const { settings } = await setup();
    vi.stubEnv("SETTINGS_SECRET", "short");
    expect(settings.view().storageAvailable).toBe(false);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SETTINGS_SECRET", undefined);
    expect(settings.view().storageAvailable).toBe(false);
  });
  it("fails closed for missing, default or changed storage keys", async () => {
    const { host, settings } = await setup();
    vi.stubEnv("SETTINGS_SECRET", "");
    await expect(settings.save(config(true))).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
    vi.stubEnv("SETTINGS_SECRET", "uichat-rag-test-secret-key-change-in-production");
    await expect(settings.save(config(true))).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
    vi.stubEnv("SETTINGS_SECRET", randomBytes(32).toString("hex"));
    await settings.save(config(false));
    await settings.close(); await host.close();
    vi.stubEnv("SETTINGS_SECRET", randomBytes(32).toString("hex"));
    const secondHost = new AtlasHost(atlasDatabasePath(dir), () => {});
    secondHost.start(null);
    const second = new AtlasModelSettings(secondHost);
    cleanup.unshift(async () => { await second.close(); await secondHost.close(); });
    await expect(second.restore()).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
    expect(second.view().status).toBe("unavailable");
    expect(wire).not.toHaveBeenCalled();
  });
  it("rejects modified ciphertext and never falls back to plaintext", async () => {
    const { host, settings } = await setup();
    await settings.save(config(false));
    await settings.close();
    await host.close();
    const db = getSqlite();
    const row = db.prepare("SELECT sealed FROM atlas_model_settings").get() as {sealed:string};
    const parts = row.sealed.split(".");
    const tag = Buffer.from(parts[2], "base64");
    tag[0] ^= 1;
    parts[2] = tag.toString("base64");
    for (const sealed of [parts.join("."), JSON.stringify(config(true))]) {
      db.prepare("UPDATE atlas_model_settings SET sealed=?").run(sealed);
      const reopenedHost = new AtlasHost(atlasDatabasePath(dir), () => {});
      reopenedHost.start(null);
      const reopened = new AtlasModelSettings(reopenedHost);
      try {
        await expect(reopened.restore()).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
        expect(reopened.view()).toMatchObject({status:"unavailable",config:null,providerFingerprint:null});
        await expect(reopened.testConnection()).rejects.toMatchObject({code:"EMBEDDING_NOT_CONFIGURED"});
      } finally {
        await reopened.close();
        await reopenedHost.close();
      }
    }
    expect(wire).not.toHaveBeenCalled();
  });

  it("switches index target and publishes only the newly configured model", async () => {
    const { host, settings } = await setup();
    await seed(host);
    await settings.save(config(true));
    await host.idle();
    const first = await host.access(r => r.store.getActiveGeneration()!);
    await settings.save({...config(true),model:"@cf/baai/bge-small-en-v1.5"});
    await host.idle();
    const next = await host.access(r => r.store.getActiveGeneration()!);
    expect(next.id).not.toBe(first.id);
    expect(next.fingerprint).not.toBe(first.fingerprint);
    expect(next.fingerprint).toBe(settings.view().providerFingerprint);
    expect(next.documentVersions.d).toBe(1);
  },20000);

  it("rejects endpoint changes without a new credential and uses OpenAI wire adapter only with consent", async () => {
    const { host, settings } = await setup();
    await settings.save(config(false));
    const next = {provider:"openai-compatible", endpoint:"https://embedding.example.invalid/v1", model:"embedding-test", dimensions:4, allowCloudTextEgress:true};
    await expect(settings.save(next)).rejects.toMatchObject({code:"INVALID_ARGUMENT"});
    await expect(settings.save({...next, endpoint:"https://user:pass@embedding.example.invalid/v1", credential})).rejects.toMatchObject({code:"INVALID_ARGUMENT"});
    await expect(settings.save({...next, endpoint:"http://embedding.example.invalid/v1", credential})).rejects.toMatchObject({code:"INVALID_ARGUMENT"});
    await settings.save({...next,credential});
    await host.idle();
    wire.mockClear();
    expect(await settings.testConnection()).toMatchObject({ok:true,dimensions:4});
    expect(String(wire.mock.calls[0][0])).toBe("https://embedding.example.invalid/v1/embeddings");
    expect(JSON.parse(String(wire.mock.calls[0][1]?.body)).input).toEqual(["Atlas embedding connection test."]);
  }, 20000);
  it("real local-login route requires the existing authority and never returns credential or provider error", async () => {
    const { settings,host } = await setup();
    initializeAuthDatabase();
    const user = getSqlite().prepare("SELECT id,username,role FROM users WHERE username='atlas-test'").get() as {id:number;username:string;role:"admin"};
    const app = Fastify();
    cleanup.unshift(() => app.close());
    app.setErrorHandler(sendRouteError);
    const builtin = createAtlasBuiltin(host, settings);
    cleanup.unshift(() => builtin.stop());
    await builtin.start();
    await registerAtlasModelRoutes(app, settings, builtin);
    expect((await app.inject({method:"PUT",url:"/atlas/agent",payload:{agentEnabled:true}})).statusCode).toBe(401);
    expect((await app.inject({method:"GET",url:"/atlas/model"})).statusCode).toBe(401);
    expect((await app.inject({method:"PUT",url:"/atlas/model",headers:{authorization:"Bearer "+legacyExtensionToken(user)},payload:config(true)})).statusCode).toBe(401);
    const headers = {authorization:"Bearer "+createLocalLoginAccessToken(user)};
    const grant = await app.inject({method:"PUT",url:"/atlas/agent",headers,payload:{agentEnabled:true}});
    expect(grant.json().data).toEqual({state:"model",agentEnabled:true});
    expect(wire).not.toHaveBeenCalled();
    const malformed = await app.inject({method:"PUT",url:"/atlas/model",
      headers:{...headers,"content-type":"application/json"},payload:JSON.stringify({credential}).slice(0,-1)+" INVALID"});
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body).not.toContain(credential);
    const saved = await app.inject({method:"PUT",url:"/atlas/model",headers,payload:config(true)});
    expect(saved.statusCode).toBe(200);
    expect(saved.body).not.toContain(credential);
    await host.idle();
    wire.mockImplementationOnce(async()=>new Response(credential,{status:401}));
    const failed = await app.inject({method:"POST",url:"/atlas/model/test",headers});
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain(credential);
    expect((await app.inject({method:"GET",url:"/atlas/model",headers})).body).not.toContain(credential);
  }, 20000);
});
