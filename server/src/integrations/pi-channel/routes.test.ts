import Fastify from "fastify";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createLocalLoginAccessToken, getAuthUserFromRequest, initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service.js";
import { getSqlite } from "@/db";
import { bindThread, initializeChannelTables, resolveBinding } from "./bindings.js";
import { installPiChannels } from "./routes.js";

const app = Fastify();
const url = "/integrations/pi-channel/bindings";
const createUser = () => userRepository.create({
  username: crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true,
});
const login = (user: ReturnType<typeof createUser>) => ({ authorization: "Bearer " + createLocalLoginAccessToken(user) });
const put = (headers: Record<string, string>, payload: Record<string, unknown>) =>
  app.inject({ method: "PUT", url, headers, payload });
const list = async (headers: Record<string, string>) => (await app.inject({ method: "GET", url, headers })).json().data;
const direct = { channel: "wecom", instanceId: "bot", kind: "direct", chatId: "peer", senderId: "peer" };

beforeAll(async () => {
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  app.addHook("preHandler", async request => {
    request.authUser = getAuthUserFromRequest(request) ?? undefined;
    if (request.headers["test-remote"] === "remoteDevice") Object.assign(request, { remoteDevice: {} });
    if (request.headers["test-remote"] === "cloudRemoteCaller") Object.assign(request, { cloudRemoteCaller: {} });
  });
  installPiChannels(app);
});
afterAll(async () => { await app.close(); });

it("only a local session can manage bindings", async () => {
  const auth = login(createUser());
  for (const [headers, status] of [
    [{}, 401], [{ ...auth, "test-remote": "remoteDevice" }, 403], [{ ...auth, "test-remote": "cloudRemoteCaller" }, 403],
  ] as const) {
    expect((await app.inject({ method: "GET", url, headers })).statusCode).toBe(status);
    expect((await app.inject({ method: "GET", url: "/integrations/pi-channel/pending", headers })).statusCode).toBe(status);
    const settings = "/integrations/pi-channel/settings";
    expect((await app.inject({method:"GET", url:settings, headers})).statusCode).toBe(status);
    expect((await app.inject({method:"PUT", url:settings, headers, payload:{}})).statusCode).toBe(status);
    expect((await app.inject({method:"POST", url:"/integrations/pi-channel/threads", headers, payload:{}})).statusCode).toBe(status);
    expect((await put(headers, { ...direct, threadId: "missing" })).statusCode).toBe(status);
    expect((await app.inject({ method: "DELETE", url: url + "/missing", headers })).statusCode).toBe(status);
  }
});

it("only the owner can see, change or remove a binding and old IDs are invalid", async () => {
  const owner = createUser();
  const headers = login(owner);
  const other = login(createUser());
  const first = threadService.createThread({ userId: owner.id, title: "first" });
  const next = threadService.createThread({ userId: owner.id, title: "next" });
  const original = (await put(headers, { ...direct, threadId: first.id })).json().data;
  expect(original.threadId).toBe(first.id);
  const updated = (await put(headers, { ...direct, threadId: next.id })).json().data;
  expect(updated.id).not.toBe(original.id);
  expect(await list(headers)).toEqual([expect.objectContaining({ id: updated.id, threadId: next.id })]);
  expect(await list(other)).toEqual([]);
  expect((await put(other, { ...direct, threadId: next.id })).statusCode).toBe(404);
  expect((await put(other, { ...direct, userId: owner.id, threadId: next.id })).statusCode).toBe(400);
  const remove = (credentials: typeof headers, id: string) =>
    app.inject({ method: "DELETE", url: url + "/" + id, headers: credentials });
  expect((await remove(other, updated.id)).statusCode).toBe(404);
  expect((await remove(headers, original.id)).statusCode).toBe(404);
  expect((await remove(headers, updated.id)).statusCode).toBe(200);
  expect(await list(headers)).toEqual([]);
});

it("requires explicit local confirmation for a private owner binding and never promotes a group", async () => {
  const owner = createUser();
  const headers = login(owner);
  const thread = threadService.createThread({ userId: owner.id, title: "owner" });
  const input = { ...direct, threadId: thread.id, asOwner: true };
  expect((await put({ ...headers, "test-remote": "cloudRemoteCaller" }, input)).statusCode).toBe(403);
  expect((await put(headers, { ...input, kind: "group" })).statusCode).toBe(400);
  expect((await put(headers, { ...input, senderId: "another" })).statusCode).toBe(400);
  expect((await put(headers, input)).json().data.audience).toBe("owner");
  expect((await list(headers))[0].audience).toBe("owner");
  expect((await put(headers, { ...direct, chatId: "other", senderId: "other", threadId: thread.id })).statusCode).toBe(400);
});

it("never upgrades an old direct binding to owner until the local user confirms that peer", () => {
  const user = createUser();
  const threadId = threadService.createThread({ userId: user.id, title: "legacy direct" }).id;
  const addr = { ...direct, kind: "direct", channel: "wecom" } as const;
  const existing = bindThread(user.id, { ...addr, asOwner: true, threadId });
  const db = getSqlite();
  db.exec("SAVEPOINT previous_schema");
  try {
    db.exec("ALTER TABLE pi_channel_bindings DROP COLUMN is_owner");
    db.exec("ALTER TABLE pi_channel_bindings DROP COLUMN remote_approval_grant");
    initializeChannelTables();
    initializeChannelTables();
    expect(resolveBinding(user.id, addr)).toBeUndefined();
    const confirmed = bindThread(user.id, { ...addr, threadId, asOwner: true });
    expect(confirmed.id).not.toBe(existing.id);
    expect(resolveBinding(user.id, addr)).toMatchObject({ id: confirmed.id, audience: "owner", remoteApproval: false });
  } finally {
    db.exec("ROLLBACK TO previous_schema; RELEASE previous_schema");
  }
});

it("binds a group once without a member list and keeps the current sender on inbound events", async () => {
  const user = createUser();
  const headers = login(user);
  const room = { kind: "group", channel: "wecom", instanceId: "bot", chatId: "room" } as const;
  const threadId = threadService.createThread({ userId: user.id, title: "shared" }).id;
  const response = await put(headers, { ...room, threadId });
  expect(response.statusCode).toBe(200);
  const id = response.json().data.id;
  for (const senderId of ["alice", "bob"]) {
    expect((await put(headers, { ...room, senderId, threadId })).json().data.id).toBe(id);
    expect(resolveBinding(user.id, { ...room, senderId })).toMatchObject({ id, senderId, audience: "group" });
  }
  expect(await list(headers)).toHaveLength(1);
  expect((await put(headers, { ...room, kind: "direct", threadId })).statusCode).toBe(400);
});

it("collapses old member bindings to the most recent room route without merging conversations", async () => {
  const user = createUser();
  const headers = login(user);
  const room = { kind: "group", channel: "wecom", instanceId: "bot", chatId: "legacy" } as const;
  const first = threadService.createThread({ userId: user.id, title: "one" });
  const second = threadService.createThread({ userId: user.id, title: "two" });
  bindThread(user.id, { ...room, threadId: first.id });
  const latest = bindThread(user.id, { ...room, threadId: second.id });
  const db = getSqlite();
  db.prepare("UPDATE pi_channel_bindings SET sender_id='alice' WHERE id=?").run(latest.id);
  db.prepare(`INSERT INTO pi_channel_bindings(id,user_id,channel,instance_id,kind,chat_id,topic_id,sender_id,thread_id)
    VALUES ('legacy-id',?,'wecom','bot','group','legacy','','bob',?)`).run(user.id, first.id);
  expect(await list(headers)).toEqual([expect.objectContaining({ id: "legacy-id", threadId: first.id })]);
  expect(resolveBinding(user.id, { ...room, senderId: "alice" })?.threadId).toBe(first.id);
  expect((await app.inject({ method: "DELETE", url: url + "/" + latest.id, headers })).statusCode).toBe(404);
  expect((await app.inject({ method: "DELETE", url: url + "/legacy-id", headers })).statusCode).toBe(200);
  expect(await list(headers)).toEqual([]);
  expect(threadService.getThreadSummaryById(second.id, user.id)).toBeTruthy();
});

it("rejects archived threads and prevents groups from taking private transcripts", async () => {
  const user = createUser();
  const headers = login(user);
  const thread = threadService.createThread({ userId: user.id, title: "private" });
  const archived = threadService.createThread({ userId: user.id, title: "archived" });
  threadService.archiveThread(archived.id, user.id);
  expect((await put(headers, { ...direct, threadId: archived.id })).statusCode).toBe(404);
  expect((await put(headers, { ...direct, threadId: thread.id })).statusCode).toBe(200);
  const group = { ...direct, kind: "group", chatId: "group", threadId: thread.id };
  expect((await put(headers, group)).statusCode).toBe(400);
  const used = threadService.createThread({ userId: user.id, title: "used" });
  threadService.createMessage(used.id, user.id, { role: "user", content: "private", parts: [{ type: "text", text: "private" }] });
  expect((await put(headers, { ...group, threadId: used.id })).statusCode).toBe(400);
  expect(await list(headers)).toEqual([expect.objectContaining({ kind: "direct", threadId: thread.id })]);
});

it("MPC-11 only the desktop can opt in a verified DM, separately for every robot", async () => {
  const owner = createUser(), headers = login(owner);
  const make = async (instanceId:string, kind="direct", asOwner=true) => {
    const threadId = threadService.createThread({userId:owner.id,title:instanceId}).id;
    const r = await put(headers,{...direct, instanceId, kind, asOwner, threadId});
    expect(r.statusCode).toBe(200);
    return r.json().data.id;
  };
  const first = await make("first"), second = await make("other");
  const guest = await make("guest","direct",false), group = await make("room","group",false);
  const toggle = (id:string, enabled:unknown, auth:Record<string,string>=headers) =>
    app.inject({method:"PUT",url:url+"/"+id+"/remote-approval",headers:auth,payload:{enabled}});
  expect((await list(headers)).every((b:{remoteApproval:boolean})=>b.remoteApproval===false)).toBe(true);
  for(const remote of ["remoteDevice","cloudRemoteCaller"])
    expect((await toggle(first,true,{...headers,"test-remote":remote})).statusCode).toBe(403);
  expect((await toggle(first,true,{})).statusCode).toBe(401);
  expect((await toggle(first,true,login(createUser()))).statusCode).toBe(404);
  expect((await toggle(first,"true")).statusCode).toBe(400);
  for(const id of [guest,group])expect((await toggle(id,true)).statusCode).toBe(404);
  expect((await toggle(first,true)).statusCode).toBe(200);
  initializeChannelTables();
  const rows=await list(headers);
  expect(rows.find((b:{id:string})=>b.id===first)).toMatchObject({remoteApproval:true});
  expect(rows.find((b:{id:string})=>b.id===second)).toMatchObject({remoteApproval:false});
  expect(JSON.stringify(rows)).not.toMatch(/grantId|grantEnabled|remote_approval_grant/);
  const switched=await make("first");
  expect((await list(headers)).find((b:{id:string})=>b.id===switched).remoteApproval).toBe(true);
  expect((await toggle(first,false)).statusCode).toBe(404);
  expect((await toggle(switched,false)).statusCode).toBe(200);
  expect((await list(headers)).every((b:{remoteApproval:boolean})=>!b.remoteApproval)).toBe(true);
});
