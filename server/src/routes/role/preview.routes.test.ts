import { EventEmitter, once } from "node:events";
import http from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preflightConfiguredDurableChat } from "@/agent/durable-runtime/configured-model";
import { getSqlite } from "@/db";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { generalSettingsRepository } from "@/db/repositories/general-settings.repository";
import { messageRepository } from "@/db/repositories/thread.repository";
import { attachCloudServices, cloudToolsFor } from "@/mcp/cloud-services";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { account, closeMemoryRoutes, openMemoryRoutes, seedTurn } from "@/test-support/memory-routes";
import roleRoute from "./index";

const chat = "/roles/preview/chat";
const model = "/roles/preview/model";
const draft = {
  name: "草稿 A",
  question: "请核对交付时间。",
  prompt: { persona: "谨慎的校对员", style: "先打开邮箱，再从正式工作区读取约定。" },
};
let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
let mode: "answer" | "error" | "park" | "tool";
let parked: PromiseWithResolvers<http.ServerResponse>;
let provider: http.Server;
let base: string;
let registry: ReturnType<typeof attachCloudServices> | undefined;
type Request = { model: string; tools?: unknown[]; messages: { role: string; content: string }[] };
const requests: Request[] = [];
const operations: string[] = [];

beforeEach(async () => {
  requests.length = operations.length = 0;
  mode = "answer";
  parked = Promise.withResolvers<http.ServerResponse>();
  fixture = await openMemoryRoutes("persona-preview");
  generalSettingsRepository.initialize();
  agentExecutionSettingsRepository.set(fixture.owner, "high");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", fixture.root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", crypto.randomUUID());
  fixture.app.addHook("onRequest", async request => {
    if (request.headers["x-device"]) Object.assign(request, { remoteDevice: { id: "paired" } });
    if (request.headers["x-cloud"]) Object.assign(request, { cloudRemoteCaller: { id: "cloud" } });
  });
  await fixture.app.register(roleRoute);
  provider = http.createServer(async (req, res) => {
    let raw = "";
    for await (const data of req) raw += data;
    requests.push(JSON.parse(raw));
    if (mode === "park") {
      parked.resolve(res);
      return;
    }
    if (mode === "error") {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "SECRET-error-body" } }));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const packet = (choices: object[], usage?: object) => res.write("data: " + JSON.stringify({
      id: "preview", object: "chat.completion.chunk", model: "gpt-4o", created: 1, choices, usage,
    }) + "\n\n");
    const content = mode === "tool" ? {
      tool_calls: [{ index: 0, id: "fake", type: "function", function: { name: "mailbox_get", arguments: "{}" } }],
    } : { content: "隔离回答" + requests.length };
    packet([{ index: 0, delta: { role: "assistant", ...content }, finish_reason: null }]);
    packet([{ index: 0, delta: {}, finish_reason: mode === "tool" ? "tool_calls" : "stop" }]);
    packet([], { prompt_tokens: 24, completion_tokens: 4, total_tokens: 28 });
    res.end("data: [DONE]\n\n");
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  base = "http://127.0.0.1:" + (provider.address() as { port: number }).port + "/v1";
});

afterEach(async () => {
  registry?.dispose();
  registry = undefined;
  provider.closeAllConnections();
  await new Promise<void>(resolve => provider.close(() => resolve()));
  await closeMemoryRoutes(fixture.app, fixture.root);
});

async function authorize() {
  const channel = "mira:application-services:v1";
  const port = Object.assign(new EventEmitter(), { connected: true, send(m: { type: string }) {
    if (m.type === "check") operations.push(m.type);
  } });
  registry = attachCloudServices(port as unknown as NodeJS.Process, async (_, init) => {
    const { id, method } = JSON.parse(String(init?.body));
    operations.push(method);
    const result = method === "server/discover"
      ? { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } }
      : { tools: [{ name: "mailbox_get", description: "SECRET-mail-tool",
        inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  port.emit("message", {
    channel, id: "fixture", type: "discover", ownerId: fixture.owner,
    binding: "a".repeat(64), endpoint: "https://mail.example.test/mcp", label: "Mail",
    scopes: ["mail.read"], expiresAt: Date.now() + 120_000, token: "SECRET-credential", allowAgent: true,
  });
  await vi.waitFor(() => expect(cloudToolsFor(fixture.owner)).toHaveLength(1));
  expect(operations).toContain("tools/list");
  operations.length = 0;
}

function send(payload?: object, extra?: Record<string, string>) {
  return fixture.app.inject({
    method: payload ? "POST" : "GET", url: payload ? chat : model, payload,
    headers: { ...fixture.user.headers, ...extra },
  });
}

const writes = () => getSqlite().prepare("SELECT total_changes() AS n").get();

it.each([false, true])("uses the same compiler with no host capabilities, cloud authorized=%s", async authorized => {
  const { owner, service } = fixture;
  await service.change(owner, { action: "create", operationId: "fixture", kind: "fact", content: "SECRET-memory" });
  const { target } = seedTurn(owner, service, "SECRET-history");
  messageRepository.saveLocalAnswer({ ...target, userId: owner }, "SECRET-answer");
  const readLocal = vi.spyOn(messageRepository, "findLocalAnswer");
  const role = roleService.createRole({ name: "SECRET-live", userId: owner, status: "active" });
  rolePreferencesService.update(role.id, owner, 0, { selfName: "个人称呼" });
  const prefs = vi.spyOn(rolePreferencesService, "get");
  fixtureMainModel(owner, base, "gpt-4o");
  if (authorized) await authorize();

  const memory = await service.getOverview(owner);
  const before = writes();
  const selected = await send();
  expect(selected.json().data).toEqual({ modelId: "gpt-4o", effort: "off" });
  expect(requests).toHaveLength(0);
  const first = await send(draft);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.json().data).toEqual({
    ...selected.json().data, coverage: expect.any(Object), text: "隔离回答1", usage: { input: 24, output: 4, totalTokens: 28 },
  });
  expect(prefs).not.toHaveBeenCalled();
  const formal = await preflightConfiguredDurableChat({
    userId: owner, messages: [{ role: "user", content: draft.question }], personaSource: draft,
  });
  expect(first.json().data.coverage).toEqual(formal.personaCoverage);
  expect(formal.persona).not.toHaveProperty("coverage");
  expect(formal.persona!.text).toContain('当前对话身份 "草稿 A"');
  expect(requests[0].messages).toEqual([
    { role: "system", content: "<instructions>\n<persona>\n" + formal.persona!.text + "\n</persona>\n</instructions>" },
    { role: "user", content: draft.question },
  ]);
  const withPrefs = await send({ ...draft, preferencesRoleId: role.id });
  expect(withPrefs.statusCode).toBe(200);
  expect(withPrefs.json().data.coverage.fields.preferences).toEqual({ status: "full" });
  expect(JSON.stringify(withPrefs.json().data.coverage)).not.toMatch(/SECRET-|个人称呼|草稿 A|校对员|Mira/);
  expect((await send({ ...draft, name: "草稿 B", prompt: { persona: "给出结论" } })).statusCode).toBe(200);
  expect(requests).toHaveLength(3);
  for (const request of requests) {
    expect(request.tools ?? []).toEqual([]);
    expect(request.messages.filter(m => m.role === "user")).toEqual([{ role: "user", content: draft.question }]);
  }
  expect(JSON.stringify(requests)).not.toMatch(/SECRET-|隔离回答/);
  expect(JSON.stringify(requests[0])).not.toContain("个人称呼");
  expect(JSON.stringify(requests[1])).toContain("个人称呼");
  expect(JSON.stringify(requests[2])).not.toMatch(/个人称呼|草稿 A|校对员/);
  expect(readLocal).not.toHaveBeenCalled();
  expect(operations).toEqual([]);
  expect(writes()).toEqual(before);
  expect(await service.getOverview(owner)).toEqual(memory);
});

it("reports only the actual field coverage of the final Pi request", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  const prompt = {
    ...draft.prompt, worldview: "雾镇的报刊亭全年营业。".repeat(100),
    scenario: "下班后", exampleDialogues: "甲：收工？乙：走吧。",
  };
  const response = await send({ ...draft, prompt });
  expect(response.statusCode).toBe(200);
  const { coverage } = response.json().data;
  const formal = await preflightConfiguredDurableChat({
    userId: fixture.owner, messages: [{ role: "user", content: draft.question }], personaSource: { ...draft, prompt },
  });
  expect(coverage).toEqual(formal.personaCoverage);
  const full = { status: "full" }, empty = { status: "omitted", reason: "empty" };
  expect(coverage.fields).toEqual({
    name: full, preferences: empty, instructions: empty, persona: full, description: empty,
    style: full, constraints: empty, worldview: { status: "omitted", reason: "budget" },
    scenario: full, exampleDialogues: full,
  });
  expect(requests[0].messages[0].content).toContain(formal.persona!.text);
  expect(requests[0].messages[0].content).toContain(prompt.exampleDialogues);
  expect(requests[0].messages[0].content).toContain(prompt.scenario);
  expect(requests[0].messages[0].content).not.toMatch(/报刊亭|budgetTokens|estimatedTokens/);
  expect(requests[0].messages[1]).toEqual({ role: "user", content: draft.question });
  const overflow = await send({ ...draft, name: "过长".repeat(1000) });
  expect(overflow.statusCode).toBe(400);
  expect(overflow.body).toContain("缩短内容或切换模型");
  expect(requests).toHaveLength(1);
});

it("uses the current account effort when the main model supports it", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-oss-120b");
  expect((await send()).json().data).toEqual({ modelId: "gpt-oss-120b", effort: "high" });
  expect((await send(draft)).statusCode).toBe(200);
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({ model: "gpt-oss-120b", reasoning_effort: "high" });
});

it("blocks remote readers, unknown config, foreign settings and extra fields before dispatch", async () => {
  expect((await send()).statusCode).toBe(503);
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  for (const device of ["x-device", "x-cloud"]) {
    expect((await send(undefined, { [device]: "1" })).statusCode).toBe(403);
    expect((await send(draft, { [device]: "1" })).statusCode).toBe(403);
  }
  const role = roleService.createRole({ name: "other", userId: account().login.owner, status: "active" });
  expect((await send({ ...draft, preferencesRoleId: role.id })).statusCode).toBe(404);
  expect((await send({ ...draft, threadId: "thread" })).statusCode).toBe(400);
  expect((await send({ ...draft, prompt: { tools: ["mail"] } })).statusCode).toBe(400);
  expect(requests).toEqual([]);
});

it.each(["error", "tool"] as const)("never retries a provider %s or runs a fabricated tool", async scenario => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  await authorize();
  const before = writes();
  mode = scenario;
  const result = await send(draft);
  expect(result.statusCode, result.body).toBe(502);
  expect(result.body).not.toContain("SECRET-");
  expect(requests).toHaveLength(1);
  expect(writes()).toEqual(before);
  expect(operations).toEqual([]);
});

it("reports a timeout and releases the HTTP stream without retry", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  mode = "park";
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const result = send(draft).then(reply => reply);
  const released = once(await parked.promise, "close");
  expect(requests).toHaveLength(1);
  deadline.abort();
  const reply = await result;
  expect(reply.statusCode).toBe(504);
  expect(reply.json().code).toBe("ROLE_PREVIEW_TIMEOUT");
  await released;
  expect(requests).toHaveLength(1);
});

it("disconnects the real provider when the client stops, then retries independently", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  await authorize();
  const before = writes();
  mode = "park";
  const url = await fixture.app.listen({ port: 0, host: "127.0.0.1" });
  const controller = new AbortController();
  const interrupted = fetch(url + chat, {
    method: "POST", headers: { ...fixture.user.headers, "content-type": "application/json" },
    body: JSON.stringify(draft), signal: controller.signal,
  });
  const released = once(await parked.promise, "close");
  expect(requests).toHaveLength(1);
  controller.abort();
  await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
  await released;
  mode = "answer";
  expect((await send(draft)).statusCode).toBe(200);
  expect(requests).toHaveLength(2);
  expect(writes()).toEqual(before);
  expect(operations).toEqual([]);
});
