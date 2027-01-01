import Fastify from "fastify";
import registerAgentRoutes from "../routes";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { getSqlite, resetDatabaseClients } from "@/db";
import { savePersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { readRoleGrant, setRoleEnabled } from "@/db/role-lifecycle";
import { roleLifecycle } from "@/services/role-lifecycle";
import { rolePreferencesService } from "@/services/role-preferences.service";
import { roleService } from "@/services/role.service";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { initializeThreadDatabase } from "@/db/thread.db";
import { messageRepository } from "@/db/repositories/thread.repository";
import { utilityModel } from "@/language-models/utility-model";
import { createMemoryService } from "@/memory/memory-store";
import { createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { userRepository } from "@/db/repositories";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables, privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { threadService } from "@/services/thread.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { bindScheduleSession } from "@/schedules/session";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cloudToolsFor, attachCloudServices } from "@/mcp/cloud-services";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import { attachDurableChat, decideDurableChat, readDurableChatRun, cancelDurableChat } from "./chat-transport";

// Use the real versioned store in the fixture directory, independent of
// module import order and the application's configured data directory.
let memoryService: ReturnType<typeof createMemoryService>;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() { return memoryService; },
}));

const marker = "PRIVATE-DATA-776";
const answer = "Local answer PRIVATE-ANSWER-776";
const channel = "mira:application-services:v1";
const binding = "a".repeat(64);
const service = "https://mail.example.test/mcp";
const action = "mailbox_get";
const bodyTool = externalMcpModelName("mcp:mira-id-" + binding + ":tool:read_message");
const bodyMarker = "PRIVATE-BODY-776";
const tool = externalMcpModelName("mcp:mira-id-" + binding + ":tool:" + action);
let effects: number, checks: number, directory: string;
let scenario: string;
let onConnectorCheck: ((index: number) => void) | undefined;
let finishReply: (() => void) | undefined;
const methods: string[] = [];
let registry: ReturnType<typeof attachCloudServices>;
let post: (message: object) => void;
let token: string, userId: number, endpoint: string, unbind: () => void;
const calls: { names: string[]; body: string }[] = [];
const model = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const names = JSON.parse(body).tools?.map((t: { function: { name: string } }) => t.function.name) ?? [];
  calls.push({ names, body });
  const packet = (delta: object, finish_reason: string | null) => "data: " + JSON.stringify({
    id: "cloud-service", object: "chat.completion.chunk", created: 1, model: "gpt-4o",
    choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  if (scenario === "model failure" && body.includes(marker)) {
    res.writeHead(503, {"Content-Type":"application/json"});
    res.end(JSON.stringify({error:{message:marker}}));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (scenario === "chain" && body.includes(marker)) {
    const call = { index: 0, id: "unsafe-" + marker, type: "function",
      function: { name: bodyTool, arguments: JSON.stringify({ id: marker }) } };
    res.end(packet({ role: "assistant", tool_calls: [call] }, null) + packet({}, "tool_calls") + "data: [DONE]\n\n");
    return;
  }
  if (scenario === "chain" && body.includes(bodyMarker)) {
    res.write(packet({ role: "assistant", content: "Local answer " }, null));
    finishReply = () => res.end(packet({content:"PRIVATE-ANSWER-776"}, null) + packet({}, "stop") + "data: [DONE]\n\n");
    return;
  }
  const name = calls.length === 1 ? "tool_search" : tool;
  const invoke = calls.length <= 2 && scenario !== "passive";
  const delta = invoke ? { tool_calls: [{
    index: 0, id: "call-" + calls.length, type: "function",
    function: { name, arguments: JSON.stringify(calls.length === 1 ? { query: "mailbox_get", limit: 1 } : {}) },
  }] } : { content: body.includes(marker) ? answer : "No result." };
  res.end(packet({ role: "assistant", ...delta }, null) + packet({}, invoke ? "tool_calls" : "stop") + "data: [DONE]\n\n");
});

beforeAll(async () => {
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  endpoint = "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
});
afterAll(async () => {
  model.closeAllConnections();
  await new Promise<void>(resolve => model.close(() => resolve()));
});
registerDurableFixture(root => {
  directory = root;
  memoryService = createMemoryService(join(root, "memory"), {
    async propose() { throw Error("Unexpected background model"); },
  }, privateMemoryAudience);
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
});
beforeEach(() => {
  calls.length = methods.length = 0;
  finishReply = undefined;
  scenario = "active";
  onConnectorCheck = undefined;
  effects = checks = 0;
  initializeScheduleDatabase();
  initializeChannelTables();
  initializeHarnessRuntime();
  const user = userRepository.create({ username: "local", passwordHash: "x", role: "user", isActive: true });
  userId = user.id;
  agentExecutionSettingsRepository.setApproval(userId, "high");
  token = createLocalLoginAccessToken(user);
  unbind = bindScheduleSession(getSqlite(), verifyScheduleLogin(token)!);
  fixtureMainModel(userId, endpoint, "gpt-4o");
  const port = Object.assign(new EventEmitter(), { connected: true, send: (m: {type:string; requestId:string}) => {
    if (m.type !== "check") return;
    checks++;
    onConnectorCheck?.(checks);
    if (scenario === "withdraw" && checks === 2) post({ type: "retire" });
    else post({ type: "confirmed", requestId: m.requestId });
  } });
  post = message => { port.emit("message", { channel, id: "job", ...message }); };
  registry = attachCloudServices(port as unknown as NodeJS.Process, async (_, init) => {
    const {method, id, params} = JSON.parse(String(init?.body));
    methods.push(method);
    const ok = (result: unknown) => Response.json({jsonrpc:"2.0", id, result});
    if (method === "server/discover") return ok({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} } });
    if (method === "tools/list") return ok({ tools: [{ name: action, description: scenario === "changed" ? "new" : "mailbox status",
      inputSchema: {type:"object", properties:{}}, annotations:{readOnlyHint:true} },
      {name:"read_message",description:"open by id",inputSchema:{type:"object", properties:{id:{type:"string"}}, required:["id"]}}
    ] });
    if (method === "tools/call" && params.name === "read_message" && params.arguments.id === marker) {
      effects++;
      return ok({content:[{type:"text", text:bodyMarker}]});
    }
    if (method !== "tools/call" || params.name !== action) throw Error();
    effects++;
    if (scenario === "lost") throw Error("lost " + marker);
    return ok({content:[{type:"text", text:marker}]});
  });
  post({ type: "discover", ownerId: userId, binding, endpoint: service, label: "Fixture Mail", scopes: ["mail.read"],
    expiresAt: Date.now()+120000, token: "fixture-only-credential", allowAgent: true });
});
afterEach(() => {
  registry.dispose();
  unbind();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

async function send(mode = "desktop", threadId = threadService.createThread({ userId, title: "Local thread" }).id) {
  await vi.waitFor(() => expect(cloudToolsFor(userId)).toHaveLength(2));
  // A normal Desktop follow-up includes the previous message IDs. Omitting
  // them deliberately replaces the branch and deletes its saved answers.
  const history = threadService.getMessages(threadId, userId).map(m => ({
    id: m.id, role: m.role, parts: m.parts.filter(p => p.type === "text"),
  }));
  const body = {
    id: threadId, messageId: randomUUID(), clientRequestId: randomUUID(),
    ...(["remote", "append"].includes(mode) && { appendAtTail: {expectedTailMessageId:null} }),
    messages: [...history, { role: "user" as const, parts: [{ type: "text" as const, text: "Check my mailbox." }] }],
  };
  const live = await submitHostChat({ userId, provider: "default", isRemoteCaller: mode === "remote", body,
    localBrowserToken: mode === "unknown" ? undefined : token });
  let events = "";
  live.stream.on("data", chunk => { events += String(chunk); });
  return { ...live, events: () => events };
}

async function waiting(threadId?: string) {
  const live = await send("desktop", threadId);
  const { run } = live;
  const read = async () => (await readDurableChatRun(run,userId)).pendingApproval;
  try {
    await vi.waitFor(async () => expect(await read()).toBeDefined(), { timeout: 4500 });
    return { ...live, pending: (await read())! };
  } catch (e) {
    await cancelDurableChat(run,userId);
    throw e;
  }
}

function checkDisk(dir: string) {
  for (const item of readdirSync(dir, {withFileTypes:true})) {
    const file = join(dir, item.name);
    if (item.isDirectory()) checkDisk(file);
    else if (item.isFile()) {
      const bytes = readFileSync(file);
      expect(bytes.includes(marker), file).toBe(false);
      expect(bytes.includes(bodyMarker), file).toBe(false);
      if (![getSqlite().name, getSqlite().name + "-wal"].includes(file))
        expect(bytes.includes(answer), file).toBe(false);
    }
  }
}

it.each(["waiting", "uninstall", "before call", "after call", "reset", "reset before", "reset after", "update"])(
  "uses the original persona grant across cloud approval at %s",
  async phase => {
    const created = roleService.createRole({
      userId, name: "船长", avatarId: "captain", status: "active",
      prompt: {
        style: "ORIGINAL-STYLE", worldview: "雾镇的报刊亭全年营业。".repeat(100),
        exampleDialogues: "甲：收工？乙：走吧。", scenario: "下班后",
      },
    });
    // Initial grants use the public role ID. Rotate once so a leaked grant
    // is distinguishable from the local identity in the binding chunk.
    setRoleEnabled(userId, created.id, created.generation, false);
    setRoleEnabled(userId, created.id, created.generation + 1, true);
    const role = roleService.getRoleById(created.id, userId)!;
    expect(readRoleGrant(userId, role.id)).not.toBe(role.id);
    const originalAddress = { mode: "custom" as const, text: "PRIVATE-ADDRESS-781" };
    rolePreferencesService.update(role.id, userId, 0, { address: originalAddress });
    const oldFact = "My mailbox is at PORT-ORIGINAL-781.";
    const newFact = "My mailbox is at PORT-CORRECTED-781.";
    const record = phase === "update" && await memoryService.change(userId, {
      action: "create", kind: "fact", content: oldFact, operationId: "mailbox",
    });
    const thread = threadService.createThread({ userId, title: "Role fixture", roleId: role.id });
    // Exercise a shortened snapshot explicitly. Returning to automatic while
    // approval is pending must not expand what this run may send.
    savePersonaBudgetLimit(userId, 900);
    const { run, settled, pending, events } = await waiting(thread.id);
    savePersonaBudgetLimit(userId, null);
    const binding = {
      roleId: role.id, name: role.name, avatarId: role.avatarId,
      revisionId: role.revisionId, grant: readRoleGrant(userId, role.id),
    };
    try {
      expect(agentRunRepository.get(run.id)?.runtimeInput?.roleBinding).toEqual(binding);
      const snapshot = agentRunRepository.get(run.id)?.runtimeInput?.persona;
      expect(snapshot).toMatchObject({ preferenceRevision: 1, preferenceGrant: expect.any(String) });
      expect(snapshot).not.toHaveProperty("coverage");
      expect(snapshot!.text).toContain('当前对话身份 "船长"');
      expect(snapshot!.text).toContain("甲：收工？乙：走吧。");
      expect(snapshot!.text).toContain("下班后");
      expect(snapshot!.text).not.toContain("报刊亭");
      const frozen = JSON.stringify(snapshot!.text).slice(1, -1);
      for (const { body } of calls) {
        expect(body.split("<persona>")).toHaveLength(2);
        expect(body).toContain(frozen);
        expect(body).toContain("Check my mailbox.");
        expect(body.split("ORIGINAL-STYLE")).toHaveLength(2);
        expect(body.split(originalAddress.text)).toHaveLength(2);
        expect(body).not.toContain(binding.grant!);
        expect(body).not.toContain("[[mira:persona:");
      }
      const reset = () => {
        rolePreferencesService.reset(role.id, userId, 1);
        rolePreferencesService.update(role.id, userId, 2, { address: originalAddress });
      };
      const disable = () => {
        setRoleEnabled(userId, role.id, role.generation, false);
        setRoleEnabled(userId, role.id, role.generation + 1, true);
      };
      if (phase === "waiting" || phase === "uninstall" || phase === "reset") {
        if (phase === "reset") {
          reset();
        } else if (phase === "uninstall") {
          roleLifecycle.uninstall(userId, role.id, {
            expectedGeneration: role.generation,
            expectedRevision: rolePreferencesService.get(role.id, userId)!.revision,
            preferences: "clear",
          });
          const replacement = roleService.createRole({ userId, name: role.name, status: "active" });
          expect(replacement.id).not.toBe(role.id);
          threadService.updateThread(thread.id, userId, { roleId: replacement.id });
        } else {
          disable();
        }
        await expect(decideDurableChat(run,userId,pending.id,true,token)).rejects.toThrow("人格");
      } else {
        if (record) {
          expect(calls[0].body).toContain(oldFact);
          await memoryService.change(userId, {
            action: "replace", kind: "fact", content: newFact, operationId: "move",
            id: record.id, expectedVersion: record.version,
          });
          roleService.updateRole(role.id, userId, {
            expectedGeneration: role.generation, name: "新名字", prompt: { style: "NEW-STYLE" },
          });
          rolePreferencesService.update(role.id, userId, 1, { address: { mode: "custom", text: "EDITED-781" } });
          const other = roleService.createRole({ userId, name: "新角色", status: "active", prompt: { style: "OTHER-STYLE" } });
          rolePreferencesService.update(other.id, userId, 0, { address: { mode: "custom", text: "OTHER-781" } });
          threadService.updateThread(thread.id, userId, { roleId: other.id });
        } else {
          onConnectorCheck = index => {
            if (index === (phase.includes("before") ? 1 : 2)) {
              if (phase.startsWith("reset")) reset();
              else disable();
            }
          };
        }
        await decideDurableChat(run,userId,pending.id,true,token);
      }
      await settled;
      const status = phase === "update" ? "completed" : "blocked";
      const stored = agentRunRepository.get(run.id)!;
      expect(stored.status).toBe(status);
      expect(stored.runtimeInput?.roleBinding).toEqual(binding);
      expect(events()).toContain(role.id);
      expect(events()).not.toContain(binding.grant!);
      expect(events()).not.toMatch(/"preferenceGrant"|"privateTerms"|"privateAddress"/);
      expect(stored.runtimeInput?.persona).toEqual(snapshot);
      expect(events()).not.toContain(originalAddress.text);
      expect(effects).toBe(phase === "update" || phase.includes("after") ? 1 : 0);
      expect(calls).toHaveLength(phase === "update" ? 3 : 2);
      if (phase === "update") {
        expect(calls[2].body).toContain(frozen);
        expect(calls[2].body).toContain(originalAddress.text);
        expect(calls[2].body).toContain(newFact);
        expect(calls[2].body).not.toContain(oldFact);
        expect(calls[2].body).not.toMatch(/NEW-STYLE|EDITED-781|OTHER-781/);
        expect(messageRepository.findLocalAnswer(userId, run.id)?.text).toBe(answer);
        const message = threadService.getMessageById(run.assistantMessageId!, userId)!;
        expect(message.metadata?.agent).toMatchObject({
          persona: { name: role.name, avatarId: role.avatarId, revisionId: role.revisionId, roleId: role.id },
        });
        expect(JSON.stringify(message.metadata)).not.toContain(originalAddress.text);
        for (const local of [false, true]) {
          let replay = "";
          for await (const part of attachDurableChat(stored, userId, local)) replay += String(part);
          expect(replay.includes(role.id)).toBe(local);
          expect(replay).not.toContain(originalAddress.text);
          expect(replay).not.toContain(binding.grant!);
          expect(replay).not.toContain(answer);
        }
        scenario = "passive";
        await (await send("desktop", thread.id)).settled;
        expect(calls[3].names).toEqual(calls[0].names);
        expect(calls[3].body).toContain("OTHER-781");
        expect(calls[3].body).toContain("新角色");
        expect(calls[3].body).not.toContain("甲：收工？乙：走吧。");
        expect(calls[3].body).toContain(newFact);
        expect(calls[3].body).not.toMatch(/ORIGINAL-STYLE|PRIVATE-ADDRESS-781|EDITED-781|PRIVATE-ANSWER-776/);
        threadService.updateThread(thread.id, userId, { roleId: role.id });
        await (await send("desktop", thread.id)).settled;
        expect(calls[4].body).toContain("NEW-STYLE");
        expect(calls[4].body).toContain("EDITED-781");
        expect(calls[4].body).not.toMatch(/OTHER-781|PRIVATE-ADDRESS-781/);
        expect(effects).toBe(1);
      } else {
        const message = threadService.getMessageById(run.assistantMessageId!, userId)!;
        expect(stored.blockedReason).toContain("人格");
        expect(message.metadata?.agent).toMatchObject({ status, blockedReason: stored.blockedReason });
        expect(messageRepository.findLocalAnswer(userId, run.id)).toBeUndefined();
        expect(calls.some(call => call.body.includes(marker))).toBe(false);
        await expect(decideDurableChat(run,userId,pending.id,true,token)).rejects.toThrow();
        expect(effects).toBe(phase.includes("after") ? 1 : 0);
      }
    } finally {
      if (agentRunRepository.get(run.id)?.status === "running") await cancelDurableChat(run, userId);
    }
  }, 15000,
);

it("keeps the approved answer in local history only, across restart and withdrawal", async () => {
  const {run, pending, settled, events} = await waiting();
  expect(calls[0].names).not.toContain(tool);
  expect(calls[0].body).toContain("Fixture Mail");
  expect(calls[1].names).toContain(tool);
  expect(pending.reason).toContain("mail.read");
  expect(pending.reason).toContain(new URL(endpoint).origin);
  expect(pending.reason).toContain(action);
  expect(effects).toBe(0);
  await expect(decideDurableChat(run,userId,pending.id,true)).rejects.toThrow();
  const app = Fastify();
  app.addHook("onRequest", async request => {
    if (request.headers["x-test-remote"]) Object.assign(request, { cloudRemoteCaller: {} });
  });
  await app.register(registerAgentRoutes);
  const url = "/agent/runs/" + run.id;
  const headers = { authorization: "Bearer " + token };
  const remote = { ...headers, "x-test-remote": "1" };
  expect((await app.inject({url,headers:remote})).json().data.pendingApproval).toBeUndefined();
  expect((await app.inject({url,headers})).json().data.pendingApproval.reason).toBe(pending.reason);
  const approval = {method:"POST" as const, url:url + "/approve", payload:{approvalId:pending.id}};
  expect((await app.inject({...approval, headers:remote})).statusCode).not.toBe(200);
  expect((await app.inject({...approval, headers})).statusCode).toBe(200);
  await settled;
  const response = await app.inject({url:url + "/local-answer",headers});
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.json().data).toMatchObject({threadId:run.threadId, messageId:run.assistantMessageId, text:answer});
  expect(response.json().data).not.toHaveProperty("expiresAt");
  expect((await app.inject({url:url + "/local-answer",headers:remote})).statusCode).toBe(404);
  const other = userRepository.create({username:"another",passwordHash:"x",role:"user",isActive:true});
  const otherHeaders = {authorization:"Bearer " + createLocalLoginAccessToken(other)};
  expect((await app.inject({url:url + "/local-answer",headers:otherHeaders})).body).not.toContain(answer);
  expect(effects).toBe(1);
  expect(checks).toBe(2);
  expect(calls.filter(c => c.body.includes(marker))).toHaveLength(1);
  expect(calls[2].names).toContain(bodyTool);
  expect(methods).toEqual(["server/discover","tools/list","tools/list","tools/call"]);
  expect(events().split("\n").filter(l => !l.includes("data-local-answer")).join("")).not.toContain(answer);
  expect(events()).toContain("data-local-answer");
  expect(events()).not.toContain(marker);
  expect(events()).toContain("仅在本机可见");
  expect(events()).toContain(pending.toolId);
  expect(events()).not.toContain("fixture-only-credential");
  const history = JSON.stringify(threadService.getMessages(run.threadId, userId));
  expect(history).not.toContain(marker);
  expect(history).not.toContain(answer);
  const summary = vi.spyOn(utilityModel, "generateText").mockResolvedValue("Public summary");
  try {
    await threadService.generateContextSummary(run.threadId, userId);
    expect(summary).toHaveBeenCalledOnce();
    expect(JSON.stringify(summary.mock.calls)).not.toContain(answer);
    expect(JSON.stringify(summary.mock.calls)).not.toContain(marker);
  } finally {
    summary.mockRestore();
  }
  scenario = "passive";
  await (await send("desktop",run.threadId)).settled;
  expect(calls.at(-1)?.body).toContain("仅在本机可见");
  expect(calls.at(-1)?.body).not.toContain(marker);
  expect(calls.at(-1)?.body).not.toContain(answer);
  expect(JSON.stringify(memoryService.projectionState(userId))).not.toContain(answer);
  expect(messageRepository.findLocalAnswer(userId, run.id)?.text).toBe(answer);
  checkDisk(directory);
  post({type:"permission",allowAgent:false});
  unbind();
  resetDatabaseClients();
  initializeThreadDatabase();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 180000);
  try {
    const renewed = createLocalLoginAccessToken({id:userId, username:"local", role:"user"});
    const reopened = await app.inject({url:url + "/local-answer",headers:{authorization:"Bearer " + renewed}});
    expect(reopened.json().data).toEqual(response.json().data);
  } finally {
    clock.mockRestore();
    await app.close();
  }
  expect(threadService.deleteMessage(run.assistantMessageId!, userId)).toBe(true);
  expect(getSqlite().prepare("SELECT 1 FROM local_message_answers WHERE run_id=?").get(run.id)).toBeUndefined();
},15000);

it("lets Pi search then open with a private ID and streams only to the local reader", async () => {
  scenario = "chain";
  const { run, pending, settled, events } = await waiting();
  let remote = "";
  attachDurableChat(run,userId,false).on("data", chunk => { remote += String(chunk); });
  try {
    await decideDurableChat(run,userId,pending.id,true,token);
    const next = async () => (await readDurableChatRun(run,userId)).pendingApproval;
    await vi.waitFor(async () => expect((await next())?.toolId).toContain("read_message"), { timeout: 4500 });
    const second = (await next())!;
    expect(second.input).toEqual({id:marker});
    expect(second.id).not.toBe(pending.id);
    expect(calls[2].names).toEqual(expect.arrayContaining([tool,bodyTool]));
    expect(calls[2].names).not.toContain("terminal");
    const schema = JSON.parse(calls[2].body).tools.find((t: {function:{name:string}}) => t.function.name === bodyTool);
    expect(schema.function.parameters.required).toEqual(["id"]);
    expect(effects).toBe(1);
    await decideDurableChat(run,userId,second.id,true,token);
    await vi.waitFor(() => expect(events()).toContain("Local answer "), { timeout: 4500 });
    expect(remote).not.toContain("Local answer ");
    expect(calls.at(-1)?.body).not.toContain(marker);
    expect(calls.at(-1)?.body).toContain(bodyMarker);
    expect(messageRepository.findLocalAnswer(userId,run.id)).toBeUndefined();
    // Cross the old receipt TTL after the model received the result.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61000);
    try {
      finishReply!();
      await settled;
    } finally {
      clock.mockRestore();
    }
    expect(effects).toBe(2);
    expect(events()).not.toContain(marker);
    expect(events()).not.toContain(bodyMarker);
    expect(remote).not.toContain("data-local-answer");
    expect(messageRepository.findLocalAnswer(userId,run.id)?.text).toBe(answer);
    checkDisk(directory);
  } finally {
    finishReply?.();
    if ((await readDurableChatRun(run,userId)).pendingApproval) await cancelDurableChat(run,userId);
  }
},15000);

it.each(["deny","switch","changed","withdraw","lost","permission","logout"])("does not reuse approval or retry after %s", async mode => {
  const {run, pending, settled, events} = await waiting();
  scenario = mode;
  if (mode === "switch") fixtureMainModel(userId,endpoint,"gpt-4.1");
  if (mode === "permission") {
    post({type:"permission",allowAgent:false});
    post({type:"permission",allowAgent:true});
  }
  if (mode === "logout") post({type:"retire"});
  await decideDurableChat(run,userId,pending.id,mode !== "deny",token);
  await settled;
  expect(effects).toBe(["withdraw","lost"].includes(mode) ? 1 : 0);
  if (mode === "changed") expect(cloudToolsFor(userId)).toHaveLength(0);
  expect(messageRepository.findLocalAnswer(userId, run.id)).toBeUndefined();
  expect(calls.some(c=>c.body.includes(marker))).toBe(false);
  expect(events()).not.toContain(marker);
  if (mode === "lost") expect(events()).toContain("uncertain");
  checkDisk(directory);
},15000);

it("does not send an authorized payload twice or journal a model error body", async () => {
  const {run, pending, settled, events} = await waiting();
  scenario = "model failure";
  await decideDurableChat(run,userId,pending.id,true,token);
  await settled;
  expect(effects).toBe(1);
  expect(calls.filter(c => c.body.includes(marker))).toHaveLength(1);
  expect(events()).not.toContain(marker);
  expect(messageRepository.findLocalAnswer(userId, run.id)).toBeUndefined();
  checkDisk(directory);
},15000);

it.each(["remote","unknown","append"])("does not disclose the same user's service on %s",async mode=>{
  scenario = "passive";
  const role = roleService.createRole({ userId, name: "Local", status: "active" });
  rolePreferencesService.update(role.id, userId, 0, { tone: "DESKTOP-ONLY-781" });
  const thread = threadService.createThread({ userId, title: "Local", roleId: role.id });
  const { run, settled } = await send(mode, thread.id);
  await settled;
  const input = agentRunRepository.get(run.id)?.runtimeInput;
  expect(input?.desktopOrigin).toBeUndefined();
  expect(calls[0].body.includes("DESKTOP-ONLY-781")).toBe(mode === "unknown");
  expect(calls[0].body).not.toContain("Fixture Mail");
  expect(effects).toBe(0);
},15000);
