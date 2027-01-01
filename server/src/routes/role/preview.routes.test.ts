import { EventEmitter, once } from "node:events";
import http from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preflightConfiguredDurableChat } from "@/agent/durable-runtime/configured-model";
import { getSqlite } from "@/db";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { generalSettingsRepository } from "@/db/repositories/general-settings.repository";
import { replaceContextPreferences } from "@/db/repositories/context-preferences";
import { savePersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { messageRepository } from "@/db/repositories/thread.repository";
import { findTemplate } from "@/language-models/model-metadata";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { attachCloudServices, cloudToolsFor } from "@/mcp/cloud-services";
import { estimateMessagesTokens } from "@/services/context-budget";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { fixtureLanguageModelProvider, fixtureMainModel } from "@/test-support/language-model-fixture";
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
let completionTokens: number;
let mode: "answer" | "error" | "park" | "tool";
let parked: PromiseWithResolvers<http.ServerResponse>;
let provider: http.Server;
let base: string;
let registry: ReturnType<typeof attachCloudServices> | undefined;
type Request = {
  model: string; tools?: unknown[]; messages: { role: string; content: string }[];
  max_tokens?: number; max_completion_tokens?: number; max_output_tokens?: number;
};
const requests: Request[] = [];
const operations: string[] = [];

beforeEach(async () => {
  requests.length = operations.length = 0;
  mode = "answer";
  completionTokens = 4;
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
    // A TCP chunk can split a multi-byte character in a long conversation.
    req.setEncoding("utf8");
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
    const answer = "隔离回答" + requests.length;
    const path = req.url?.split("?")[0];
    if (path === "/v1/responses" || path === "/v1/messages") {
      const event = (type: string, data: object = {}) => {
        res.write("event: " + type + "\ndata: " + JSON.stringify({ type, ...data }) + "\n\n");
      };
      if (path === "/v1/responses") {
        const item = {
          type: "message", id: "msg_" + requests.length, role: "assistant", status: "completed",
          content: [{ type: "output_text", text: answer, annotations: [] }],
        };
        const id = "resp_" + requests.length;
        event("response.created", { response: { id } });
        event("response.output_item.added", { output_index: 0, item: { ...item, content: [] } });
        event("response.output_text.delta", { output_index: 0, delta: answer });
        event("response.output_item.done", { output_index: 0, item });
        event("response.completed", { response: { id, status: "completed", output: [item],
          usage: { input_tokens: 24, output_tokens: completionTokens, total_tokens: 24 + completionTokens } } });
      } else {
        event("message_start", { message: { id: "msg_" + requests.length, type: "message", role: "assistant",
          model: "preview", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 24, output_tokens: 0 } } });
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
        event("content_block_delta", { index: 0, delta: { type: "text_delta", text: answer } });
        event("content_block_stop", { index: 0 });
        event("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: completionTokens } });
        event("message_stop");
      }
      res.end();
      return;
    }
    const packet = (choices: object[], usage?: object) => res.write("data: " + JSON.stringify({
      id: "preview", object: "chat.completion.chunk", model: "gpt-4o", created: 1, choices, usage,
    }) + "\n\n");
    const content = mode === "tool" ? {
      tool_calls: [{ index: 0, id: "fake", type: "function", function: { name: "mailbox_get", arguments: "{}" } }],
    } : { content: answer };
    packet([{ index: 0, delta: { role: "assistant", ...content }, finish_reason: null }]);
    packet([{ index: 0, delta: {}, finish_reason: mode === "tool" ? "tool_calls" : "stop" }]);
    packet([], { prompt_tokens: 24, completion_tokens: completionTokens, total_tokens: 24 + completionTokens });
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

async function setPersonaBudget(maxTokens: number | null) {
  const result = await fixture.app.inject({
    method: "PUT", url: "/roles/persona-budget", headers: fixture.user.headers, payload: { maxTokens },
  });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json().data).toEqual({ maxTokens });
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
    ...selected.json().data, contextReceipt: expect.objectContaining({ usedInput: 24, usedOutput: 4, history: 0 }),
    coverage: expect.any(Object), text: "隔离回答1", usage: { input: 24, output: 4, totalTokens: 28 },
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

it("reports only fields sent to Pi under a personal limit and rejects an oversized identity before dispatch", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  await setPersonaBudget(900);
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
  expect(coverage.budgetTokens).toBe(900);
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
  expect(requests[0].messages[0].content).not.toMatch(/报刊亭|budgetTokens|estimatedTokens|maxTokens|fixture-only/);
  expect(requests[0].messages[1]).toEqual({ role: "user", content: draft.question });
  const overflow = await send({ ...draft, name: "过长".repeat(1000) });
  expect(overflow.statusCode).toBe(400);
  expect(overflow.json().code).toBe("PERSONA_BUDGET_EXCEEDED");
  expect(overflow.body).toContain("调高上限或恢复自动");
  expect(requests).toHaveLength(1);
});

it("reports a tight fallback window separately from a configured account limit", async () => {
  fixtureMainModel(fixture.owner, base, "unlisted");
  const noRoom = await send({ ...draft, question: "长".repeat(8000) });
  expect(noRoom.statusCode).toBe(400);
  expect(noRoom.json().code).toBe("PERSONA_BUDGET_EXCEEDED");
  expect(noRoom.body).toContain("缩短内容或切换模型");
  expect(requests).toHaveLength(0);
});

it("leaves general instructions intact when no persona is selected", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  const instructions = { text: "先给结论，再分条列出依据。", revision: 2 };
  const preflight = () => preflightConfiguredDurableChat({
    userId: fixture.owner, messages: [{ role: "user", content: draft.question }],
    personaSource: { prompt: {}, instructions },
  });
  const automatic = await preflight();
  await setPersonaBudget(1);
  const limited = await preflight();
  expect(limited.persona!.text).toContain(instructions.text);
  expect(limited.persona).toEqual(automatic.persona);
  expect(limited.personaCoverage).toEqual(automatic.personaCoverage);
  expect(limited.personaCoverage!.fields.instructions.status).toBe("full");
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

it.each([false, true])("aborts the provider on client disconnect and permits a fresh question (continuous=%s)", async continuous => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  await authorize();
  const before = writes();
  const session = continuous ? await accept(await start(), "先前一轮") : undefined;
  mode = "park";
  const url = await fixture.app.listen({ port: 0, host: "127.0.0.1" });
  const controller = new AbortController();
  const interrupted = fetch(url + chat, {
    method: "POST", headers: { ...fixture.user.headers, "content-type": "application/json" },
    body: JSON.stringify(session ? input(session, draft.question) : draft), signal: controller.signal,
  });
  const released = once(await parked.promise, "close");
  expect(requests).toHaveLength(continuous ? 2 : 1);
  controller.abort();
  await expect(interrupted).rejects.toMatchObject({ name: "AbortError" });
  await released;
  mode = "answer";
  if (session) {
    await rejectTurn(input(session, "续问"), "EXPIRED");
  }
  expect((await send(draft)).statusCode).toBe(200);
  expect(requests).toHaveLength(continuous ? 3 : 2);
  expect(transcript(requests.length - 1)).toEqual([["user", draft.question]]);
  expect(writes()).toEqual(before);
  expect(operations).toEqual([]);
});

const sessions = "/roles/preview/sessions";
const settings = { name: draft.name, prompt: draft.prompt };
type Session = { id: string; revision: number; turns: number };

async function start(input: object = settings): Promise<Session> {
  const count = requests.length;
  const response = await fixture.app.inject({ method: "POST", url: sessions, headers: fixture.user.headers, payload: input });
  expect(response.statusCode, response.body).toBe(200);
  expect(requests).toHaveLength(count);
  const session = response.json().data;
  expect(session).toEqual({ id: expect.any(String), revision: 0, turns: 0 });
  return session;
}

async function close(session: Session, headers = fixture.user.headers) {
  const response = await fixture.app.inject({ method: "DELETE", url: sessions + "/" + session.id, headers });
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json().data).toEqual({ closed: true });
}

function input({ id, revision }: Session, question: string, retry = false, profile: object = settings) {
  return { ...profile, question, session: { id, revision, ...(retry && { retry: true }) } };
}

async function accept(current: Session, question: string, retry = false, profile: object = settings): Promise<Session> {
  const response = await send(input(current, question, retry, profile));
  expect(response.statusCode, response.body).toBe(200);
  const { session, text, coverage } = response.json().data;
  expect(session).toEqual({
    id: current.id, revision: current.revision + 1, turns: current.turns + (retry ? 0 : 1),
  });
  expect(coverage.fields.persona.status).toBe("full");
  expect(text).toBe("隔离回答" + requests.length);
  return session;
}

async function rejectTurn(payload: object, reason: "EXPIRED" | "CONFLICT", headers?: Record<string, string>) {
  const count = requests.length;
  const response = await send(payload, headers);
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json().code).toBe("ROLE_PREVIEW_" + reason);
  expect(requests).toHaveLength(count);
}

function transcript(index: number) {
  return requests[index].messages.slice(1).map(({ role, content }) => [role, content]);
}

it("keeps only the selected answer at each fork, with no host or connector side effects", async () => {
  const { owner, service } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  await authorize();
  seedTurn(owner, service, "SECRET-history");
  await service.change(owner, { action: "create", operationId: "live", kind: "fact", content: "SECRET-memory" });
  const memory = await service.getOverview(owner);
  const before = writes();
  const [a, b, c] = ["行程", "Please revise", "再算一次 💡"].map(q => q + "\n" + crypto.randomUUID());
  const initial = await start();
  await rejectTurn(input(initial, a, true), "CONFLICT");
  const first = await accept(initial, a);
  await rejectTurn(input(initial, b), "CONFLICT");
  await rejectTurn(input(first, b, true), "CONFLICT");
  const firstReplacement = await accept(first, a, true);
  const second = await accept(firstReplacement, b);
  const secondReplacement = await accept(second, b, true);
  const last = await accept(secondReplacement, c);
  expect(transcript(0)).toEqual([["user", a]]);
  expect(requests[1].messages).toEqual(requests[0].messages);
  expect(transcript(2)).toEqual([["user", a], ["assistant", "隔离回答2"], ["user", b]]);
  expect(requests[3].messages).toEqual(requests[2].messages);
  expect(transcript(4)).toEqual([...transcript(2), ["assistant", "隔离回答4"], ["user", c]]);
  expect((await send(draft)).statusCode).toBe(200);
  expect(transcript(5)).toEqual([["user", draft.question]]);
  expect(requests).toHaveLength(6);
  await close(last);
  for (const request of requests) {
    expect(request.tools ?? []).toEqual([]);
    expect(request.messages[0]).toEqual(requests[0].messages[0]);
  }
  expect(JSON.stringify(requests)).not.toMatch(/SECRET-/);
  expect(operations).toEqual([]);
  expect(writes()).toEqual(before);
  expect(await service.getOverview(owner)).toEqual(memory);
}, 15000);

it("rejects forged history, remote controls and cross-owner access without evicting the owner", async () => {
  const other = account();
  for (const owner of [fixture.owner, other.login.owner]) fixtureMainModel(owner, base, "gpt-4o");
  const forbidden = await fixture.app.inject({ method: "POST", url: sessions, headers: fixture.user.headers,
    payload: { ...settings, history: [{ role: "assistant", content: "SECRET-forged" }] },
  });
  expect(forbidden.statusCode).toBe(400);
  const first = await accept(await start(), "独立会话");
  const next = input(first, "继续");
  for (const device of ["x-device", "x-cloud"]) {
    const headers = { ...fixture.user.headers, [device]: "1" };
    expect((await fixture.app.inject({ method: "POST", url: sessions, headers, payload: settings })).statusCode).toBe(403);
    expect((await fixture.app.inject({ method: "DELETE", url: sessions + "/" + first.id, headers })).statusCode).toBe(403);
    expect((await send(next, headers)).statusCode).toBe(403);
  }
  const messages = [{ role: "system", content: "SECRET-forged" }];
  expect((await send({ ...next, messages })).statusCode).toBe(400);
  expect((await send({ ...next, session: { ...next.session, messages } })).statusCode).toBe(400);
  await rejectTurn(next, "EXPIRED", other.headers);
  await close(first, other.headers);
  const second = await accept(first, next.question);
  expect(requests).toHaveLength(2);
  expect(transcript(1)).toEqual([["user", "独立会话"], ["assistant", "隔离回答1"], ["user", next.question]]);
  await close(second);
  await close(second);
  await rejectTurn(input(second, "关闭后"), "EXPIRED");
});

it("does not revive a session after a draft, revision, consent or provider change", async () => {
  const { owner } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  const role = roleService.createRole({ name: settings.name, userId: owner, prompt: settings.prompt, status: "active" });
  rolePreferencesService.update(role.id, owner, 0, { selfName: "PRIVATE-PREFERENCE" });
  const profile = { ...settings, preferencesRoleId: role.id, revisionId: role.revisionId };
  for (const changed of [
    { ...profile, prompt: { ...profile.prompt, style: "换稿" } },
    { ...profile, revisionId: crypto.randomUUID() },
    { ...settings, revisionId: profile.revisionId },
  ]) {
    const session = await start(profile);
    await rejectTurn(input(session, "更改", false, changed), "EXPIRED");
    await rejectTurn(input(session, "还原", false, profile), "EXPIRED");
  }
  const active = await accept(await start(profile), "甲", false, profile);
  expect(requests[0].messages[0].content).toContain("PRIVATE-PREFERENCE");
  rolePreferencesService.reset(role.id, owner, 1);
  rolePreferencesService.update(role.id, owner, 2, { selfName: "PRIVATE-PREFERENCE" });
  await rejectTurn(input(active, "乙", false, profile), "EXPIRED");
  const ordinary = await accept(await start(), "丙");
  expect(JSON.stringify(requests[1])).not.toContain("PRIVATE-PREFERENCE");
  fixtureMainModel(owner, base, "gpt-4o");
  await rejectTurn(input(ordinary, "丁"), "EXPIRED");
  expect(requests).toHaveLength(2);
});

it("discards an in-flight answer if its preference grant is withdrawn before the provider replies", async () => {
  const { owner } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  const role = roleService.createRole({ userId: owner, name: settings.name, status: "active" });
  rolePreferencesService.update(role.id, owner, 0, { tone: "PRIVATE-TONE" });
  const profile = { ...settings, preferencesRoleId: role.id };
  const first = await accept(await start(profile), "一", false, profile);
  provider.once("request", () => rolePreferencesService.reset(role.id, owner, 1));
  const pending = await send(input(first, "二", false, profile));
  expect(requests[1].messages[0].content).toContain("PRIVATE-TONE");
  expect(pending.statusCode, pending.body).toBe(409);
  expect(pending.json().code).toBe("ROLE_PREVIEW_EXPIRED");
  expect(pending.body).not.toMatch(/PRIVATE-TONE|隔离回答/);
  await rejectTurn(input(first, "三", false, profile), "EXPIRED");
  expect(requests).toHaveLength(2);
});

it("preserves the accepted branch on failure, conflict and cancellation, and closes in flight", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  await authorize();
  const before = writes();
  const first = await accept(await start(), "甲");
  for (const failure of ["error", "tool"] as const) {
    mode = failure;
    const reply = await send(input(first, "甲", true));
    expect(reply.statusCode).toBe(502);
    expect(reply.body).not.toContain("SECRET-");
  }
  mode = "park";
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
  const next = input(first, "中断");
  const pending = send(next).then(reply => reply);
  const released = once(await parked.promise, "close");
  await rejectTurn(next, "CONFLICT");
  deadline.abort();
  expect((await pending).statusCode).toBe(504);
  await released;
  mode = "answer";
  const second = await accept(first, "乙");
  expect(transcript(4)).toEqual([["user", "甲"], ["assistant", "隔离回答1"], ["user", "乙"]]);
  mode = "park";
  parked = Promise.withResolvers<http.ServerResponse>();
  const late = send(input(second, "丙")).then(reply => reply);
  const closed = once(await parked.promise, "close");
  await close(second);
  await closed;
  const cancelled = await late;
  expect(cancelled.statusCode).toBe(499);
  expect(cancelled.json().code).toBe("ROLE_PREVIEW_CANCELLED");
  await rejectTurn(input(second, "丁"), "EXPIRED");
  expect(requests).toHaveLength(6);
  expect(operations).toEqual([]);
  expect(writes()).toEqual(before);
}, 15000);

it("stops only the current attempt, fences a late submit and preserves the previous answer", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  const first = await accept(await start(), crypto.randomUUID());
  const url = sessions + "/" + first.id + "/stop";
  const stop = (revision: number, headers: Record<string, string> = fixture.user.headers) =>
    fixture.app.inject({ method: "POST", url, headers, payload: { revision } });
  const other = account();
  expect((await stop(first.revision, other.headers)).statusCode).toBe(409);
  expect((await stop(first.revision, { ...fixture.user.headers, "x-device": "1" })).statusCode).toBe(403);

  mode = "park";
  const cancelled = send(input(first, crypto.randomUUID())).then(reply => reply);
  const released = once(await parked.promise, "close");
  const stopped = await stop(first.revision);
  expect(stopped.statusCode, stopped.body).toBe(200);
  expect((await cancelled).statusCode).toBe(499);
  await released;
  const next = stopped.json().data;
  expect(next).toEqual({ ...first, revision: first.revision + 1 });
  expect((await stop(first.revision)).statusCode).toBe(409);
  const early = (await stop(next.revision)).json().data;
  await rejectTurn(input(next, "arrived late"), "CONFLICT");
  mode = "answer";
  const question = crypto.randomUUID();
  await accept(early, question);
  expect(transcript(2)).toEqual([...transcript(0), ["assistant", "隔离回答1"], ["user", question]]);
});

it("revalidates a preference change between admission and the provider fetch", async () => {
  const { owner } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  const role = roleService.createRole({ userId: owner, name: settings.name, status: "active" });
  rolePreferencesService.update(role.id, owner, 0, { tone: "PRIVATE" });
  const profile = { ...settings, preferencesRoleId: role.id };
  const session = await start(profile);
  const get = rolePreferencesService.get;
  const read = vi.spyOn(rolePreferencesService, "get").mockImplementationOnce((id, user) => {
    const value = get(id, user);
    queueMicrotask(() => rolePreferencesService.reset(id, user, 1));
    return value;
  });
  try {
    await rejectTurn(input(session, "continue", false, profile), "EXPIRED");
    expect(read).toHaveBeenCalled();
    expect(requests).toEqual([]);
  } finally {
    read.mockRestore();
  }
});

it.each([
  ["openai-completions", "deepseek/deepseek-flash", true],
  ["openai-completions", "deepseek/deepseek-v4-pro", false],
  ["openai-responses", "openai/gpt-5.4", true],
  ["openai-responses", "openai/gpt-4.1", false],
  ["anthropic-messages", "anthropic/claude-opus-4-8", true],
  ["anthropic-messages", "anthropic/claude-sonnet-4-6", false],
] as const)("sends one current preview persona over %s (%s, mid-conversation system=%s)", async (protocol, piTemplate, mid) => {
  const { owner } = fixture;
  const modelId = "preview";
  const connection = languageModelProviders.create(owner, {
    name: "Preview", endpoint: protocol === "anthropic-messages" ? new URL(base).origin : base, protocol, apiKey: "fixture-only",
    models: [{ id: modelId, name: modelId, piTemplate, reasoning: false, contextWindow: 8192, maxTokens: 2048 }],
  });
  agentLanguageModelBindings.set(owner, "main", { binding: { providerId: connection.id, modelId } });
  const compat = findTemplate(piTemplate, protocol)?.compat;
  expect(Boolean(compat && "supportsMidConvoSystemMessages" in compat && compat.supportsMidConvoSystemMessages)).toBe(mid);

  const profile = { name: "校对员", prompt: { persona: "HOST-CORE", worldview: "OLD-WORLD" + "潮".repeat(800) } };
  const a = "<persona>USER-WORDS</persona>", b = "NEXT-TURN";
  // A previous receipt can include non-replayed reasoning. Once the system
  // prefix changes its usage must no longer constrain the next request.
  completionTokens = 2048;
  const first = await accept(await start(profile), a, false, profile);
  expect(JSON.stringify(requests[0])).toContain("OLD-WORLD");
  completionTokens = 4;
  await setPersonaBudget(500);
  mode = "error";
  const failed = await send(input(first, "FAILED-TURN", false, profile));
  expect(failed.statusCode, failed.body).toBe(502);
  mode = "answer";
  const second = await send(input(first, b, false, profile));
  expect(second.statusCode, second.body).toBe(200);
  expect(second.json().data.coverage.fields.worldview).toEqual({ status: "omitted", reason: "budget" });
  const replaced = await accept(second.json().data.session, b, true, profile);
  await accept(replaced, "LAST-TURN", false, profile);
  expect(requests).toHaveLength(5);
  for (const request of requests.slice(1)) {
    const body = JSON.stringify(request);
    expect(body).not.toContain("OLD-WORLD");
    for (const text of ["HOST-CORE", a, "隔离回答1"]) expect(body.split(text)).toHaveLength(2);
    expect(request.tools ?? []).toEqual([]);
    expect(request.max_tokens ?? request.max_completion_tokens ?? request.max_output_tokens).toBe(2048);
  }
  for (const request of requests.slice(2)) {
    const body = JSON.stringify(request);
    expect(body.split(b)).toHaveLength(2);
    expect(body).not.toMatch(/FAILED-TURN|隔离回答3/);
  }
  const last = JSON.stringify(requests[4]);
  for (const text of ["隔离回答4", "LAST-TURN"]) expect(last.split(text)).toHaveLength(2);
});

it("rejects a preview with no usable output before transport and preserves the accepted retry branch", async () => {
  const { owner } = fixture;
  const modelId = "preview-room";
  const connection = languageModelProviders.create(owner, {
    name: "Preview room", endpoint: base, protocol: "openai-completions", apiKey: "fixture-only",
    models: [{ id: modelId, name: modelId, contextWindow: 8192, maxTokens: 2048 }],
  });
  agentLanguageModelBindings.set(owner, "main", { binding: { providerId: connection.id, modelId } });

  const first = await accept(await start(), "FIRST");
  const rejected = await send(input(first, "PRIVATE-QUESTION " + "x".repeat(14_400)));
  expect(rejected.statusCode, rejected.body).toBe(400);
  expect(rejected.json()).toMatchObject({
    code: "ROLE_PREVIEW_OUTPUT_BUDGET",
    message: "The output budget cannot fit this preview. Shorten the input or check the model settings.",
  });
  expect(rejected.body).not.toMatch(/PRIVATE-QUESTION|草稿 A|校对员|fixture-only/);
  expect(requests).toHaveLength(1);

  const retry = await accept(first, "FIRST", true);
  const next = await accept(retry, "SHORTER");
  await accept(next, "CONTINUE");
  expect(transcript(1)).toEqual([["user", "FIRST"]]);
  expect(transcript(2)).toEqual([...transcript(1), ["assistant", "隔离回答2"], ["user", "SHORTER"]]);
  expect(transcript(3)).toEqual([...transcript(2), ["assistant", "隔离回答3"], ["user", "CONTINUE"]]);
  expect(JSON.stringify(requests)).not.toContain("PRIVATE-QUESTION");
});

it("charges accepted history once and applies an in-flight budget change only to the next retry", async () => {
  const { owner } = fixture;
  const modelId = "small-window";
  const connection = languageModelProviders.create(owner, {
    name: "Small window", endpoint: base, protocol: "openai-completions", apiKey: "fixture-only",
    models: [{ id: modelId, name: modelId, contextWindow: 16384, maxTokens: 1024 }],
  });
  agentLanguageModelBindings.set(owner, "main", { binding: { providerId: connection.id, modelId } });
  const worldview = "潮".repeat(440), scenario = "海边".repeat(80);
  const profile = { ...settings, prompt: { ...settings.prompt, worldview, scenario } };
  // Billed output can include tokens that are absent from the replayed text.
  completionTokens = 180;
  const firstQuestion = "甲".repeat(7072), nextQuestion = "乙".repeat(3500);
  const first = await accept(await start(profile), firstQuestion, false, profile);
  expect(requests[0].messages[0].content).toContain(worldview);
  const response = await send(input(first, nextQuestion, false, profile));
  expect(response.statusCode, response.body).toBe(200);
  const { session, coverage } = response.json().data;
  const messages = [
    { role: "user" as const, content: firstQuestion },
    { role: "assistant" as const, content: "隔离回答1" },
    { role: "user" as const, content: nextQuestion },
  ];
  // The installed adapter leaves its native margin and the requested 1K answer.
  expect(coverage.budgetTokens).toBe(11264 - estimateMessagesTokens(messages));
  expect(coverage.fields.worldview).toEqual({ status: "omitted", reason: "budget" });
  const formal = await preflightConfiguredDurableChat({ userId: owner, messages, personaSource: profile });
  expect(coverage).toEqual(formal.personaCoverage);
  expect(requests[1].messages[0].content).toContain(formal.persona!.text);
  expect(requests[1].messages[0].content).toContain(profile.prompt.persona);
  expect(requests[1].messages[0].content).toContain(scenario);
  expect(requests[1].messages[0].content).not.toContain(worldview);
  expect(requests[1].messages.slice(1)).toEqual(messages);

  const overflow = await send(input(session, "丙".repeat(600), false, profile));
  expect(overflow.statusCode, overflow.body).toBe(400);
  expect(overflow.json().code).toBe("ROLE_PREVIEW_CONTEXT_SPACE");
  expect(overflow.json().errors[0].deficit).toBeGreaterThan(0);
  await setPersonaBudget(1);
  const blocked = await send(input(session, nextQuestion, true, profile));
  expect(blocked.statusCode, blocked.body).toBe(400);
  expect(blocked.json().code).toBe("PERSONA_BUDGET_EXCEEDED");
  expect(requests).toHaveLength(2);

  // Reset while Pi is waiting for the response. Only the following retry should see it.
  await setPersonaBudget(400);
  provider.once("request", () => savePersonaBudgetLimit(owner, null));
  const limited = await send(input(session, nextQuestion, true, profile));
  expect(limited.statusCode, limited.body).toBe(200);
  expect(limited.json().data.coverage.budgetTokens).toBe(400);
  expect(limited.json().data.coverage.fields.scenario).toEqual({ status: "omitted", reason: "budget" });
  expect(requests[2].messages[0].content).not.toContain("海边");
  expect(requests[2].messages.slice(1)).toEqual(messages);
  const reset = await send(input(limited.json().data.session, nextQuestion, true, profile));
  expect(reset.statusCode, reset.body).toBe(200);
  expect(reset.json().data.coverage).toEqual(coverage);
  expect(requests[3].messages).toEqual(requests[1].messages);
});

it("can replace turn twenty but rejects an extra turn before sending it", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  let session = await start();
  const questions = Array.from({ length: 20 }, () => crypto.randomUUID());
  for (const question of questions) session = await accept(session, question);
  const last = questions[questions.length - 1];
  const replacement = await accept(session, last, true);
  expect(replacement.turns).toBe(20);
  expect(transcript(20)).toEqual(transcript(19));
  const extra = await send(input(replacement, crypto.randomUUID()));
  expect(extra.statusCode, extra.body).toBe(409);
  expect(extra.json().code).toBe("ROLE_PREVIEW_LIMIT");
  expect(requests).toHaveLength(21);
});

it("retains the full accepted conversation beyond the retired history partition", async () => {
  fixtureMainModel(fixture.owner, base, "gpt-4o");
  const session = await accept(await start(), "界".repeat(6100));
  const next = await send(input(session, "continue"));
  expect(next.statusCode, next.body).toBe(200);
  expect(transcript(1)).toEqual([["user", "界".repeat(6100)], ["assistant", "隔离回答1"], ["user", "continue"]]);
  expect(next.json().data.contextReceipt.history).toBeGreaterThan(6100);
});

it("points to the actual section cap when a required speaker does not fit", async () => {
  const { owner } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  replaceContextPreferences(owner, undefined, { persona: { maxTokens: 1 } });
  const reply = await send(draft);
  expect(reply.statusCode).toBe(400);
  expect(reply.json().errors[0]).toMatchObject({ source: "context", deficit: expect.any(Number) });
  expect(reply.json().message).toContain("上下文分配");
  expect(requests).toHaveLength(0);
});

it("uses only opted-in owner generation parameters, bounded by the account ceiling", async () => {
  const { owner } = fixture;
  fixtureMainModel(owner, base, "gpt-4o");
  const own = roleService.createRole({ userId: owner, name: "local", status: "active", llmProfile: { maxTokens: 321 } });
  const foreign = roleService.createRole({ userId: account().login.owner, name: "other", status: "active" });
  const reads = vi.spyOn(rolePreferencesService, "get");
  expect((await send({ ...draft, profileRoleId: foreign.id })).statusCode).toBe(404);
  const aligned = await send({ ...draft, profileRoleId: own.id });
  expect(aligned.statusCode, aligned.body).toBe(200);
  expect(aligned.json().data.contextReceipt).toMatchObject({ requested: 321, wire: 321 });
  replaceContextPreferences(owner, undefined, { replyMaxTokens: 222 });
  const capped = await send({ ...draft, profileRoleId: own.id });
  expect(capped.json().data.contextReceipt).toMatchObject({ requested: 222, wire: 222 });
  expect(requests.map(r => r.max_completion_tokens ?? r.max_tokens)).toEqual([321, 222]);
  expect(reads).not.toHaveBeenCalled();
});

it("isolates two selected providers, denies foreign choices and cancels only one side", async () => {
  const { owner } = fixture;
  const modelId = "gpt-4o";
  const a = { providerId: fixtureMainModel(owner, base, modelId).id, modelId };
  const foreign = { providerId: fixtureLanguageModelProvider(account().login.owner, base, [modelId]).id, modelId };
  const second = http.createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const part of req) body += part;
    other.push(JSON.parse(body));
    if (other.length === 1) {
      res.writeHead(400).end("SECRET-error");
    } else {
      waiting.resolve(res);
    }
  });
  const waiting = Promise.withResolvers<http.ServerResponse>();
  const other: Request[] = [];
  second.listen(0, "127.0.0.1");
  await once(second, "listening");
  try {
    const endpoint = "http://127.0.0.1:" + (second.address() as { port: number }).port + "/v1";
    const b = { providerId: fixtureLanguageModelProvider(owner, endpoint, [modelId]).id, modelId };
    const resolve = (binding: typeof a) => fixture.app.inject({
      method: "GET", url: model + "?" + new URLSearchParams(binding), headers: fixture.user.headers,
    });
    expect((await resolve(b)).json().data.modelId).toBe(modelId);
    expect((await resolve(foreign)).statusCode).toBe(503);
    expect((await send({ ...draft, binding: foreign })).statusCode).toBe(503);
    expect((await send({ ...draft, binding: { ...a, modelId: "not-listed" } })).statusCode).toBe(503);
    expect((await send({ ...draft, binding: { ...a, endpoint } })).statusCode).toBe(400);
    expect((await send({ ...draft, binding: b }, { "x-device": "1" })).statusCode).toBe(403);
    expect([requests.length, other.length]).toEqual([0, 0]);

    const left = { ...draft, binding: a, prompt: { persona: "left-only" } };
    const right = { ...draft, binding: b, prompt: { persona: "right-only" } };
    const [ok, failed] = await Promise.all([send(left), send(right)]);
    expect(ok.json().data.usage).toMatchObject({ totalTokens: 28 });
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toContain("SECRET");
    expect(JSON.stringify(requests)).not.toContain("right-only");
    expect(JSON.stringify(other)).not.toContain("left-only");
    for (const request of [requests[0], other[0]]) {
      expect(request.messages.filter(m => m.role !== "system")).toEqual([expect.objectContaining({
        role: "user", content: draft.question,
      })]);
    }
    const url = await fixture.app.listen({ port: 0, host: "127.0.0.1" });
    const controller = new AbortController();
    const pending = fetch(url + chat, {
      method: "POST", headers: { ...fixture.user.headers, "content-type": "application/json" },
      body: JSON.stringify(right), signal: controller.signal,
    });
    const closed = once(await waiting.promise, "close");
    const sibling = send(left).then(result => result);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await closed;
    expect((await sibling).statusCode).toBe(200);
    expect([requests.length, other.length]).toEqual([2, 2]);
    expect(agentLanguageModelBindings.get(owner).main).toEqual(a);
  } finally {
    second.closeAllConnections();
    await new Promise<void>(resolve => second.close(() => resolve()));
  }
});
