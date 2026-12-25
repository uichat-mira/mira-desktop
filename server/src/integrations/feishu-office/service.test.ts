import Fastify from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createLocalLoginAccessToken, getAuthUserFromRequest, initializeAuthDatabase, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { withLocalChujieAuthority } from "@/services/chujie-observation.service";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { getToolImplementation } from "@/harness/registry";
import { prepareDurableContext } from "@/agent/durable-runtime/capability-projection";
import { initializeExternalMcpDatabase } from "@/mcp/external";
import type { ToolInvocationContext } from "@/tools/core/definitions";
import { bindThread, initializeChannelTables, type Binding } from "../pi-channel/bindings";
import { FeishuOfficeError, OFFICE_SCOPES, type FeishuOfficeCli, type FeishuDeviceLogin } from "./cli";
import { installFeishuOffice } from "./routes";
import { officePrefix } from "./operations";
import { builtinBinding } from "@/mcp/builtin";
import { addShortcuts, parseBotCatalog, shortcutSpec, type BotCatalog } from "./bot-catalog";
import { createFeishuOffice } from "./service";

vi.mock("../feishu/bots", () => ({
  feishuBotSettings: () => ({ appId: "cli_fixture", appSecret: "secret-fixture", enabled: true, domain: "feishu" }),
}));

const app = Fastify();
const url = "/integrations/pi-channel/feishu/robot/office";
let token: string, profile: string, userId: number;
let openId = "ou_me";
const newUser = () => userRepository.create({ username: crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true });
const thread = () => threadService.createThread({ userId, title: "Feishu Office" }).id;
const bind = (peer: string, asOwner: boolean, instanceId = "cli_fixture", kind = "direct") =>
  bindThread(userId, { channel: "feishu", threadId: thread(), senderId: peer, chatId: peer, kind, instanceId, asOwner });
const grant = async (): Promise<FeishuDeviceLogin> => ({
  verificationUrl: "https://accounts.feishu.cn/device", expiresIn: 60, complete: async () => {},
});
const call = vi.fn<FeishuOfficeCli["call"]>();
let grantedScopes = new Set<string>(OFFICE_SCOPES);
let dynamicCatalog: BotCatalog = new Map();
const callCommand = vi.fn(async (command: { args: string[]; stdin?: string }, writing: boolean) =>
  ({ ok: true, writing, args: command.args }));
const open = async (): Promise<FeishuOfficeCli> => ({
  version: "1.0.101", call,
  verify: async () => ({ appId: "cli_fixture", domain: "feishu", openId, scopes: new Set(grantedScopes) }),
  catalog: async () => dynamicCatalog,
  describe: async (method: string) => {
    const entry = dynamicCatalog.get(method);
    if (!entry) throw new FeishuOfficeError("invalid");
    return entry;
  },
  callCommand,
});
const cleanup = vi.fn(async () => {});
const post = (path: string, payload = {}, auth = token) => app.inject({
  method: "POST", url: url + path, headers: { authorization: "Bearer " + auth }, payload,
});
async function login() {
  const start = await post("/login");
  expect(start.statusCode, start.body).toBe(200);
  expect(start.body).not.toContain("secret-fixture");
  const { flowId } = start.json().data;
  await vi.waitFor(async () => expect((await post("/login/poll", { flowId })).json().data.status).toBe("ready"));
}
async function tools(threadId: string, channelAccess?: Binding) {
  const ctx = await prepareDurableContext({ userId, threadId, channelAccess } as Parameters<typeof prepareDurableContext>[0]);
  return ctx.toolExposure?.eligibleTools.filter(id => id.startsWith(officePrefix));
}
function runner(binding: Binding, op: string, prefix = officePrefix) {
  const threadId = binding.threadId;
  const run = agentRunRepository.create({
    userId, threadId, goal: { id: crypto.randomUUID(), text: "test", constraints: [], successCriteria: [], riskLevel: "low" },
    runtimeInput: { messages: [], workspaceRoot: process.cwd(), durableCandidate: true,
      channelAccess: { id: binding.id, audience: binding.audience } },
  });
  agentRunRepository.update(run.id, { status: "running" });
  const tool = getToolImplementation(prefix + op)!;
  return async (args: Record<string, unknown>) => JSON.stringify(await tool.execute({
    userId, threadId, args, invocationId: crypto.randomUUID(), turnId: run.id, signal: new AbortController().signal,
  } as ToolInvocationContext));
}

beforeAll(async () => {
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  initializeChannelTables();
  initializeExternalMcpDatabase();
  initializeHarnessRuntime();
  const user = newUser();
  userId = user.id;
  token = createLocalLoginAccessToken(user);
  profile = verifyLocalBrowserProfileToken(token)!;
  app.addHook("preHandler", async request => { request.authUser = getAuthUserFromRequest(request) ?? undefined; });
  installFeishuOffice(app, undefined, open, grant, cleanup);
  await app.ready();
});
afterAll(async () => { await app.close(); resetHarnessRuntime(); });

it("admits the seven fixed and four dynamic tools for the desktop and its owner DM only", async () => {
  await login();
  const owner = bind("ou_me", true);
  const ids = await tools(owner.threadId, owner);
  expect(ids).toHaveLength(11);
  expect(ids.filter(id => id.startsWith(officePrefix + "feishu_office_"))).toHaveLength(4);
  const threadId = thread();
  expect(await withLocalChujieAuthority({ userId, threadId, token }, () => tools(threadId))).toEqual(ids);
  expect(await tools(threadId)).toEqual([]);
  for (const other of [bind("ou_guest", false), bind("room", false, "cli_fixture", "group"), bind("ou_me", true, "cli_other")]) {
    expect(await tools(other.threadId, other)).toEqual([]);
    expect(await withLocalChujieAuthority({ userId, threadId: other.threadId, token }, () => tools(other.threadId))).toEqual([]);
  }
  expect((await post("/revoke", {}, createLocalLoginAccessToken(newUser()))).statusCode).toBe(403);
  expect(await tools(owner.threadId, owner)).toEqual(ids);
});

it("reconciles uncertain document writes only with a pre-write baseline and repeats with reads only", async () => {
  await login();
  const execute = runner(bind("ou_me", true), "feishu_doc_update");
  const args = { doc: "docABC", command: "append", revisionId: 1, content: "new" };
  const before = { document: { document_id: args.doc, revision_id: 1, content: "old" } };
  const after = { document: { document_id: args.doc, revision_id: 2, content: "old\nnew" } };
  call.mockReset()
    .mockResolvedValueOnce(before)
    .mockRejectedValueOnce(new FeishuOfficeError("unknown"))
    .mockResolvedValueOnce(after);
  expect(await execute(args)).toContain("reconciled_applied");
  expect(call.mock.calls.map(c => c[0])).toEqual(["docs.fetch", "docs.update", "docs.fetch"]);
  // A repeated identical write within the window only reads back. Without the
  // original pre-write baseline it cannot claim verification.
  call.mockReset().mockResolvedValueOnce(after);
  expect(await execute(args)).toContain("duplicate");
  expect(call.mock.calls).toEqual([]);
});

it("updates a single record, reads its fields back, and blocks stale tools on identity change", async () => {
  await login();
  const execute = runner(bind("ou_me", true), "feishu_base_record_update");
  const args = { base: "basABC", tableId: "tblA", recordId: "recA", fields: { fldA: "new" } };
  call.mockReset().mockResolvedValueOnce({}).mockResolvedValueOnce({
    fields: ["标题"], field_id_list: ["fldA"], record_id_list: ["recA"], data: [["new"]],
  });
  expect(await execute(args)).toContain("verified");
  expect(call.mock.calls.map(c => c[0])).toEqual(["base.record-update", "base.record-get"]);
  expect(call.mock.calls[1]![1]).toMatchObject({ recordId: "recA", fieldIds: ["fldA"] });
  openId = "ou_other";
  expect(await execute(args)).toContain("mismatch");
  const refresh = await app.inject({ method: "PUT", url, headers: { authorization: "Bearer " + token }, payload: { enabled: true } });
  expect(refresh.json().data.state).toBe("mismatch");
  expect(call).toHaveBeenCalledTimes(2);
  openId = "ou_me";
});

it("revocation during a read discards its result and stops subsequent calls", async () => {
  await login();
  const execute = runner(bind("ou_me", true), "feishu_doc_get");
  call.mockReset().mockImplementationOnce(async () => {
    await post("/revoke");
    return { document: { content: "must-not-escape" } };
  });
  const result = await execute({ doc: "docABC" });
  expect(result).not.toContain("must-not-escape");
  expect(result).toContain("revoked");
  expect(await execute({ doc: "docABC" })).toContain("revoked");
  expect(call).toHaveBeenCalledTimes(1);
  expect(getToolImplementation(officePrefix + "feishu_doc_get")).toBeUndefined();
});

it("does not reactivate a grant if revoked while requesting the device code", async () => {
  const handle = await grant();
  const complete = vi.fn(handle.complete);
  let release!: (handle: FeishuDeviceLogin) => void;
  const office = createFeishuOffice(open, () => new Promise(resolve => { release = resolve; }), cleanup);
  try {
    const start = office.startLogin(userId, profile, "pending");
    await office.invalidate("pending");
    release({ ...handle, complete });
    await expect(start).rejects.toMatchObject({ code: "cancelled" });
    expect(complete).not.toHaveBeenCalled();
    expect(office.view(userId, profile, "pending").state).toBe("disabled");
  } finally { office.close(); }
});

it("MPC-17 binds bot-only office calls to the live app, even without personal OAuth", async () => {
  const { registerBotOffice } = await import("./bot-service");
  const { botPrefix } = await import("./bot-identity");
  const { parseBotCatalog } = await import("./bot-catalog");
  const catalog = parseBotCatalog(JSON.stringify(["list", "create"].map(action => ({
    name: "calendar calendars " + action, description: action, inputSchema: { properties: { data: {} } },
    _meta: { access_tokens: ["bot"], risk: action === "list" ? "read" : "write" },
  }))));
  const a = new AbortController(), b = new AbortController();
  const connection = (appId: string) => appId === "cli_a" ? a : appId === "cli_b" ? b : undefined;
  const invoked = vi.fn(async (id: string) => ({ id, access_token: "do-not-disclose" }));
  const bot = registerBotOffice((user, id) => user === userId && connection(id)
    ? { id, signal: connection(id)!.signal } : undefined, async id => ({
    catalog, describe: async method => catalog.get(method)!, prepare: async () => {},
    call: async () => invoked(id),
  }));
  const group = bind("group17", false, "cli_a", "group");
  const guest = bind("guest17", false, "cli_b");
  const owner = bind("owner17", true, "cli_a");
  const rogue = bind("other17", false, "cli_other");
  const exposure = async (binding: Binding) => {
    const ctx = await prepareDurableContext({ userId, threadId: binding.threadId, channelAccess: binding } as Parameters<typeof prepareDurableContext>[0]);
    return ctx.toolExposure!.eligibleTools.filter(id => id.startsWith(botPrefix) || id.startsWith(officePrefix));
  };
  try {
    for (const binding of [guest, group, owner]) {
      const ids = await exposure(binding);
      expect(ids).toHaveLength(4);
      expect(ids.every(id => id.startsWith(botPrefix))).toBe(true);
    }
    expect(await exposure(rogue)).toEqual([]);
    const read = { method: "calendar.calendars.list" };
    const write = { method: "calendar.calendars.create", data: { summary: "MPC-17" } };
    const run = (binding: Binding, tool: string) => runner(binding, "feishu_bot_" + tool, botPrefix);
    expect(await run(group, "search")({method: write.method})).toContain("feishu_bot_write");
    expect(await run(guest, "read")(write)).toContain("invalid");
    expect(await run(rogue, "read")(read)).toContain("revoked");
    expect(invoked).not.toHaveBeenCalled();
    const visible = await run(guest, "read")(read);
    expect(visible).toContain("cli_b");
    expect(visible).not.toContain("do-not-disclose");
    invoked.mockRejectedValueOnce(new FeishuOfficeError("denied", "resource"));
    expect(await run(guest, "read")(read)).toContain("denied");
    invoked.mockRejectedValueOnce(new FeishuOfficeError("unknown", "timeout"));
    expect(await run(group, "write")(write)).toContain("unknown");
    expect(await run(group, "write")(write)).toContain("unknown");
    expect(invoked.mock.calls).toEqual([["cli_b"], ["cli_b"], ["cli_a"]]);
    invoked.mockImplementationOnce(async () => { a.abort(); return {id: "private-after-revoke", access_token: ""}; });
    expect(await run(group, "read")(read)).not.toContain("private-after-revoke");
    expect(await exposure(group)).toEqual([]);
    expect(await exposure(guest)).toHaveLength(4);
  } finally { bot.close(); }
});

it("derives the office binding from the conversation grant and rotates it after revoke and re-login", async () => {
  await login();
  const owner = bind("ou_me", true);
  const scope = { userId, threadId: owner.threadId, channelAccess: { id: owner.id, audience: owner.audience } };
  const id = officePrefix + "feishu_base_records_query";
  const first = builtinBinding(id, scope);
  expect(typeof first).toBe("string");
  // An ordinary re-check keeps the same authorization epoch.
  const refresh = await app.inject({ method: "PUT", url, headers: { authorization: "Bearer " + token }, payload: { enabled: true } });
  expect(refresh.statusCode).toBe(200);
  expect(builtinBinding(id, scope)).toBe(first);
  // Revoke removes the binding immediately.
  expect((await post("/revoke")).statusCode).toBe(200);
  expect(builtinBinding(id, scope)).toBeUndefined();
  // Re-authorization starts a new epoch: the old approval fingerprint cannot match.
  await login();
  const second = builtinBinding(id, scope);
  expect(typeof second).toBe("string");
  expect(second).not.toBe(first);
});

function buildDynamicCatalog(): BotCatalog {
  const schema = JSON.stringify([
    { name: "sheets spreadsheets get", description: "Get spreadsheet",
      inputSchema: { properties: { params: { type: "object" }, data: { type: "object" } }, required: ["params"] },
      _meta: { risk: "read", access_tokens: ["bot", "user"], scopes: ["sheets:spreadsheet:readonly"] } },
  ]);
  const cat = parseBotCatalog(schema, "user");
  addShortcuts(cat, "docs", "  +create  Create a document");
  addShortcuts(cat, "base", "  +record-batch-create  Create records");
  cat.set("docs.+create", shortcutSpec(cat.get("docs.+create")!,
    "Risk: write\n      --title string   title\n      --content string   body", "user", true));
  cat.set("base.+record-batch-create", shortcutSpec(cat.get("base.+record-batch-create")!,
    "Risk: write\n      --base-token string   base\n      --table-id string   table\n      --json string   records", "user", true));
  return cat;
}

it("discovers and calls official personal capabilities through the shared dynamic tools", async () => {
  dynamicCatalog = buildDynamicCatalog();
  grantedScopes = new Set([...OFFICE_SCOPES, "sheets:spreadsheet:readonly"]);
  try {
    await login();
    const owner = bind("ou_me", true);
    const payload = (raw: string) => {
      const reply = JSON.parse(raw) as { content: { text: string }[]; isError: boolean };
      return { isError: reply.isError, body: JSON.parse(reply.content[0]!.text) as Record<string, any> };
    };
    const run = (op: string) => runner(owner, op);
    // Search uses the official catalog and marks known scope availability.
    const found = payload(await run("feishu_office_search")({ query: "文档" }));
    expect(found.isError).toBe(false);
    const docsEntry = found.body.methods.find((m: any) => m.method === "docs.+create");
    expect(docsEntry).toBeTruthy();
    expect(docsEntry.availability).toBe("unknown"); // shortcut help has no scope declaration
    const sheetsFound = payload(await run("feishu_office_search")({ query: "sheets" }));
    expect(sheetsFound.body.methods.find((m: any) => m.method === "sheets.spreadsheets.get").availability).toBe("granted");
    // Describe returns official parameters and which tool to use.
    const detail = payload(await run("feishu_office_search")({ method: "docs.+create" }));
    expect(detail.body.tool).toBe("feishu_office_write");
    expect(detail.body.input.properties.options.properties.title).toMatchObject({ type: "string" });
    // Write: structured official command with the user identity.
    callCommand.mockClear();
    const write = payload(await run("feishu_office_write")({ method: "docs.+create", options: { title: "T", content: "body" } }));
    expect(write.isError).toBe(false);
    expect(write.body.identity).toBe("user");
    expect(callCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: ["docs", "+create", "--title=T", "--content=-", "--as=user"], stdin: "body" }),
      true, expect.any(AbortSignal));
    // Read: a schema method with params.
    const read = payload(await run("feishu_office_read")({ method: "sheets.spreadsheets.get", params: { spreadsheet_token: "s1" } }));
    expect(read.isError).toBe(false);
    expect(callCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: ["sheets", "spreadsheets", "get", "--params={\"spreadsheet_token\":\"s1\"}", "--as=user"] }),
      false, expect.any(AbortSignal));
    // Risk routing: a write method through the read tool is rejected.
    const wrong = payload(await run("feishu_office_read")({ method: "docs.+create", options: { title: "x" } }));
    expect(wrong.isError).toBe(true);
    expect(wrong.body.error).toBe("invalid");
    // Record create shortcut is discovered and built for the personal identity too.
    callCommand.mockClear();
    const record = payload(await run("feishu_office_write")({ method: "base.+record-batch-create",
      options: { "base-token": "b1", "table-id": "t1", json: "{\"records\":[{}]}" } }));
    expect(record.isError).toBe(false);
    expect(callCommand).toHaveBeenCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(["base", "+record-batch-create", "--as=user"]) }),
      true, expect.any(AbortSignal));
  } finally {
    grantedScopes = new Set(OFFICE_SCOPES);
    dynamicCatalog = new Map();
  }
});

it("reports a missing scope on a dynamic call without switching identity or retrying the write", async () => {
  dynamicCatalog = buildDynamicCatalog();
  grantedScopes = new Set([...OFFICE_SCOPES, "sheets:spreadsheet:readonly"]);
  try {
    await login();
    const owner = bind("ou_me", true);
    const payload = (raw: string) => {
      const reply = JSON.parse(raw) as { content: { text: string }[]; isError: boolean };
      return { isError: reply.isError, body: JSON.parse(reply.content[0]!.text) as Record<string, any> };
    };
    // The official CLI itself reports the missing scope for this call.
    callCommand.mockRejectedValueOnce(new FeishuOfficeError("denied", "scope", ["sheets:spreadsheet:readonly"]));
    const denied = payload(await runner(owner, "feishu_office_read")({
      method: "sheets.spreadsheets.get", params: { spreadsheet_token: "s1" },
    }));
    expect(denied.isError).toBe(true);
    expect(denied.body).toMatchObject({
      identity: "user", error: "denied", detail: "scope",
      missingScopes: ["sheets:spreadsheet:readonly"],
    });
    // The failure is attributed to permissions, and identity is never swapped.
    expect(denied.body.action).toContain("权限");
    // Immediately after the platform rejection the dynamic catalog must stop
    // claiming that scope is granted (verified before any re-verify could run).
    const found = payload(await runner(owner, "feishu_office_search")({ query: "sheets" }));
    expect(found.body.methods.find((m: any) => m.method === "sheets.spreadsheets.get").availability)
      .toBe("missing");
    // A later call still speaks as the user identity: no bot fallback, no retry.
    const after = payload(await runner(owner, "feishu_office_read")({
      method: "sheets.spreadsheets.get", params: { spreadsheet_token: "s1" },
    }));
    expect(after.isError).toBe(false);
    expect(callCommand).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: expect.arrayContaining(["--as=user"]) }),
      false, expect.any(AbortSignal));
    expect(after.body).toMatchObject({ identity: "user" });
    expect(JSON.stringify(after.body)).not.toContain('"identity":"bot"');
  } finally {
    grantedScopes = new Set(OFFICE_SCOPES);
    dynamicCatalog = new Map();
  }
});

it("reports requested, actual and per-operation scope evidence without treating defaults as full access", async () => {
  const previous = new Set(grantedScopes);
  grantedScopes = new Set([...OFFICE_SCOPES.filter(scope => scope !== "base:record:update"),
    "sheets:spreadsheet:readonly", "im:message:readonly"]);
  try {
    await login();
    const got = await app.inject({ method: "GET", url, headers: { authorization: "Bearer " + token } });
    expect(got.statusCode, got.body).toBe(200);
    const office = got.json().data;
    expect(office.state).toBe("ready");
    expect(office.requestedScopes).toEqual([...OFFICE_SCOPES]);
    expect(office.grantedScopes).toEqual(OFFICE_SCOPES.filter(scope => scope !== "base:record:update"));
    expect(office.missingScopes).toEqual(["base:record:update"]);
    expect(office.actualScopes).toEqual(expect.arrayContaining(["sheets:spreadsheet:readonly", "im:message:readonly"]));
    expect(office.actualScopes).not.toContain("base:record:update");
    expect(office.operations).toHaveLength(7);
    expect(office.operations.find((item: any) => item.id === "feishu_base_record_update"))
      .toMatchObject({ available: false, missingScopes: expect.arrayContaining(["base:record:update"]) });
    expect(office.operations.find((item: any) => item.id === "feishu_doc_get"))
      .toMatchObject({ available: true, missingScopes: [] });
    expect(office.tools).not.toContain("feishu_base_record_update");

    const revoked = await post("/revoke");
    expect(revoked.statusCode, revoked.body).toBe(200);
    const after = revoked.json().data;
    expect(after.actualScopes).toBeUndefined();
    expect(after.operations).toBeUndefined();
    expect(after.requestedScopes).toEqual([...OFFICE_SCOPES]);
  } finally {
    grantedScopes = previous;
  }
});
