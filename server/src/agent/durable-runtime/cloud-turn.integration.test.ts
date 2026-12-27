import Fastify from "fastify";
import registerAgentRoutes from "../routes";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { getSqlite } from "@/db";
import { createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { userRepository } from "@/db/repositories";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables } from "@/integrations/pi-channel/bindings";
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
import { decideDurableChat, readDurableChatRun, cancelDurableChat } from "./chat-transport";
import { localCloudAnswer } from "./cloud-models";

const marker = "PRIVATE-DATA-776";
const channel = "mira:application-services:v1";
const binding = "a".repeat(64);
const service = "https://mail.example.test/mcp";
const action = "mailbox_get";
const tool = externalMcpModelName("mcp:mira-id-" + binding + ":tool:" + action);
let effects: number, checks: number, directory: string;
let scenario: string;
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
  const name = calls.length === 1 ? "tool_search" : tool;
  const invoke = calls.length <= 2 && scenario !== "passive";
  const delta = invoke ? { tool_calls: [{
    index: 0, id: "call-" + calls.length, type: "function",
    function: { name, arguments: JSON.stringify(calls.length === 1 ? { query: "mailbox" } : {}) },
  }] } : { content: body.includes(marker) ? "Private reply " + marker : "No result." };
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
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
});
beforeEach(() => {
  calls.length = 0;
  scenario = "active";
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
    if (scenario === "withdraw" && checks === 2) post({ type: "retire" });
    else post({ type: "confirmed", requestId: m.requestId });
  } });
  post = message => { port.emit("message", { channel, id: "job", ...message }); };
  registry = attachCloudServices(port as unknown as NodeJS.Process, async (_, init) => {
    const {method, id, params} = JSON.parse(String(init?.body));
    const ok = (result: unknown) => Response.json({jsonrpc:"2.0", id, result});
    if (method === "server/discover") return ok({ supportedVersions: ["2026-07-28"], capabilities: { tools: {} } });
    if (method === "tools/list") return ok({ tools: [{ name: action, description: scenario === "changed" ? "new" : "mailbox status",
      inputSchema: {type:"object", properties:{}}, annotations:{readOnlyHint:true} }] });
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
  await vi.waitFor(() => expect(cloudToolsFor(userId)).toHaveLength(1));
  const body = {
    id: threadId, messageId: randomUUID(), clientRequestId: randomUUID(),
    ...(["remote", "append"].includes(mode) && { appendAtTail: {expectedTailMessageId:null} }),
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "Check my mailbox." }] }],
  };
  const live = await submitHostChat({ userId, provider: "default", isRemoteCaller: mode === "remote", body,
    localBrowserToken: mode === "unknown" ? undefined : token });
  let events = "";
  live.stream.on("data", chunk => { events += String(chunk); });
  return { ...live, events: () => events };
}

async function waiting() {
  const live = await send();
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
    else if (item.isFile()) expect(readFileSync(file).includes(marker),file).toBe(false);
  }
}

it("delivers one explicit local result to the named model, never to public chat, automatic context or storage", async () => {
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
  expect(response.json().data).toMatchObject({threadId:run.threadId, messageId:run.assistantMessageId, text:"Private reply " + marker});
  expect((await app.inject({url:url + "/local-answer",headers:remote})).body).not.toContain(marker);
  await app.close();
  expect(effects).toBe(1);
  expect(checks).toBe(2);
  expect(calls.filter(c => c.body.includes(marker))).toHaveLength(1);
  expect(calls[2].names).toHaveLength(0);
  expect(localCloudAnswer(run)).toBeUndefined();
  expect(localCloudAnswer(run,token)?.text).toContain(marker);
  expect(events()).not.toContain(marker);
  expect(events()).toContain("仅在本机短时显示");
  expect(events()).toContain(pending.toolId);
  expect(events()).not.toContain("fixture-only-credential");
  expect(JSON.stringify(threadService.getMessages(run.threadId,userId))).not.toContain(marker);
  scenario = "passive";
  await (await send("desktop",run.threadId)).settled;
  expect(calls.at(-1)?.body).not.toContain(marker);
  checkDisk(directory);
  post({type:"permission",allowAgent:false});
  expect(localCloudAnswer(run,token)).toBeUndefined();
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
  expect(localCloudAnswer(run,token)).toBeUndefined();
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
  expect(localCloudAnswer(run,token)).toBeUndefined();
  checkDisk(directory);
},15000);

it.each(["remote","unknown","append"])("does not disclose the same user's service on %s",async mode=>{
  scenario = "passive";
  await (await send(mode)).settled;
  expect(calls[0].body).not.toContain("Fixture Mail");
  expect(effects).toBe(0);
},15000);
