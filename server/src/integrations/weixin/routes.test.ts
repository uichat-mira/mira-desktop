/// <reference lib="es2024.promise" />
import Fastify from "fastify";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createLocalLoginAccessToken, getAuthUserFromRequest, initializeAuthDatabase } from "@/db/auth.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getSqlite, resetDatabaseClients } from "@/db";
import { userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service";
import { encryptSecret } from "@/utils/crypto";
import { installPiChannels } from "../pi-channel/routes";
import { installWeixin } from "./routes";
import { bindThread, initializeChannelTables, listBindings } from "../pi-channel/bindings";
import { identities, identity, initializeWeixin, read, write } from "./store";

const app = Fastify();
const request = vi.fn<typeof fetch>();
const base = "/integrations/weixin";
const instance = (bot = "wx") => base + "/instances/" + encodeURIComponent(bot);
const bindingPath = "/integrations/pi-channel/bindings";
const response = (packet: unknown) => request.mockResolvedValueOnce(Response.json(packet));
const confirmed = { status: "confirmed", ilink_bot_id: "wx", ilink_user_id: "peer", bot_token: "secret-synthetic" };
const target = { instanceId: "wx", senderId: "peer", chatId: "peer", kind: "direct", channel: "weixin" };
function user() {
  const u = userRepository.create({ username: crypto.randomUUID(), passwordHash: "hash", role: "user", isActive: true });
  const headers = { authorization: "Bearer " + createLocalLoginAccessToken(u) };
  const threadId = threadService.createThread({ userId: u.id, title: "Local test" }).id;
  return {
    id: u.id, headers, threadId,
    async qr(replaceBotId?: string) {
      response({ qrcode: "server-only", qrcode_img_content: "display" });
      const res = await app.inject({ method: "POST", url: base + "/qr", headers, payload: { replaceBotId } });
      expect(res.body).not.toContain("server-only");
      expect(res.json().data.qrContent).toBe("display");
      return res.json().data.sessionId as string;
    },
    poll: (sessionId: string, verifyCode?: string) => app.inject({
      method: "POST", url: base + "/qr/poll", headers, payload: { sessionId, verifyCode },
    }),
    bind: (extra = {}) => app.inject({ method: "PUT", url: bindingPath, headers, payload: { ...target, threadId, ...extra } }),
    cancel: (sessionId: string) => app.inject({ method: "DELETE", url: base + "/qr/" + sessionId, headers }),
    unlink: (bot?: string) => app.inject({ method: "DELETE", url: instance(bot), headers }),
  };
}

let legacy: ReturnType<typeof user>;
let legacyBinding: string;
let legacyRow: unknown;
beforeAll(() => {
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  initializeChannelTables();
  legacy = user();
  const db = getSqlite();
  db.exec(`CREATE TABLE pi_channel_weixin (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    bot TEXT NOT NULL UNIQUE, peer TEXT NOT NULL, origin TEXT NOT NULL,
    generation TEXT NOT NULL, credential TEXT, context TEXT, cursor TEXT
  )`);
  db.prepare("INSERT INTO pi_channel_weixin VALUES (?,?,?,?,?,?,?,?)").run(legacy.id, "legacy", "peer",
    "https://ilinkai.weixin.qq.com", crypto.randomUUID(), encryptSecret("old-token"),
    encryptSecret("old-context"), encryptSecret("old-cursor"));
  legacyRow = db.prepare("SELECT * FROM pi_channel_weixin").get();
  legacyBinding = bindThread(legacy.id, { ...target, instanceId: "legacy", threadId: legacy.threadId }).id;
  app.addHook("preHandler", async req => {
    req.authUser = getAuthUserFromRequest(req) ?? undefined;
    if (req.headers["test-remote"]) Object.assign(req, { remoteDevice: {} });
  });
  installPiChannels(app);
  installWeixin(app, request);
});
afterAll(async () => { await app.close(); resetDatabaseClients(); });

it("preserves an encrypted legacy login and its thread when initialization is repeated", async () => {
  initializeWeixin();
  initializeWeixin();
  expect(getSqlite().prepare("SELECT * FROM pi_channel_weixin WHERE user_id=?").all(legacy.id)).toEqual([legacyRow]);
  const saved = identity(legacy.id, "legacy")!;
  expect(read(legacy.id, saved, "credential")).toBe("old-token");
  expect(read(legacy.id, saved, "context")).toBe("old-context");
  expect(read(legacy.id, saved, "cursor")).toBe("old-cursor");
  expect(listBindings(legacy.id)).toMatchObject([{ id: legacyBinding, threadId: legacy.threadId }]);
  const res = await app.inject({ url: base + "/instances", headers: legacy.headers });
  expect(res.json().data).toEqual([{
    botId: "legacy", peerId: "peer", threadId: legacy.threadId, status: "stopped", lastError: null,
  }]);
});

it("keeps the QR transaction local, refreshes expired codes, accepts a PIN only when prompted", async () => {
  const alice = user();
  const bob = user();
  for (const [headers, status] of [[{}, 401], [{ ...alice.headers, "test-remote": "1" }, 403]] as const) {
    expect((await app.inject({ method: "POST", headers, url: base + "/qr" })).statusCode).toBe(status);
  }
  expect(request).not.toHaveBeenCalled();
  const first = await alice.qr();
  const [url, init] = request.mock.calls[0];
  expect(String(url)).toBe("https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3");
  expect(init?.method).toBe("POST");
  expect(JSON.parse(String(init?.body))).toEqual({ local_token_list: [] });
  expect(init?.headers).not.toHaveProperty("Authorization");
  expect((await bob.poll(first)).statusCode).toBe(400);
  expect((await alice.poll(first, "1234")).statusCode).toBe(400);
  response({ status: "expired" });
  expect((await alice.poll(first)).json().data.status).toBe("expired");
  const next = await alice.qr();
  expect((await alice.poll(first)).statusCode).toBe(400);
  for (const [wire, status] of [["wait", "waiting"], ["scaned", "scanned"], ["need_verifycode", "verify_code"]]) {
    response({ status: wire });
    expect((await alice.poll(next)).json().data.status).toBe(status);
  }
  response(confirmed);
  const result = await alice.poll(next, "1984");
  expect(result.json().data).toEqual({ status: "confirmed", botId: "wx", peerId: "peer" });
  expect(result.body).not.toContain(confirmed.bot_token);
  expect(String(request.mock.calls.at(-1)?.[0])).toContain("verify_code=1984");
  expect((await alice.poll(next)).statusCode).toBe(400);
  expect((await app.inject({ method: "POST", url: instance() + "/start", headers: alice.headers })).statusCode).toBe(400);
  for (const extra of [{ kind: "group" }, { senderId: "other" }, { chatId: "room" }, { instanceId: "wrong" }, { topicId: "x" }]) {
    expect((await alice.bind(extra)).statusCode).toBe(403);
  }
  expect((await bob.bind()).statusCode).toBe(403);
  const bobScan = await bob.qr();
  response(confirmed);
  expect((await bob.poll(bobScan)).statusCode).toBe(403);
  expect(identity(bob.id, "wx")).toBeUndefined();
  expect((await alice.bind()).statusCode).toBe(200);
  const old = identity(alice.id, "wx")!;
  write(alice.id, old, "cursor", "cursor-opaque");
  write(alice.id, old, "context", "context-opaque");
  const raw = getSqlite().prepare("SELECT * FROM pi_channel_weixin WHERE user_id=?").get(alice.id);
  for (const marker of [confirmed.bot_token, "cursor-opaque", "context-opaque"]) {
    expect(JSON.stringify(raw)).not.toContain(marker);
  }
  const replace = await alice.qr("wx");
  response({ ...confirmed, ilink_user_id: "replacement", bot_token: "another-secret" });
  expect((await alice.poll(replace)).statusCode).toBe(200);
  const current = identity(alice.id, "wx")!;
  expect(read(alice.id, current, "context")).toBeUndefined();
  expect(read(alice.id, current, "cursor")).toBeUndefined();
  expect(() => read(alice.id, old, "credential")).toThrow();
  expect(() => write(alice.id, old, "context", "late")).toThrow();
  expect((await app.inject({ url: bindingPath, headers: alice.headers })).json().data).toEqual([]);
  expect((await alice.bind()).statusCode).toBe(403);
  const link = await alice.bind({ senderId: "replacement", chatId: "replacement" });
  const removed = await app.inject({ method: "DELETE", url: bindingPath + "/" + link.json().data.id, headers: alice.headers });
  expect(removed.statusCode).toBe(200);
  expect(identity(alice.id, "wx")).toBeUndefined();
});

it("rejects absent identity, untrusted endpoints, stale confirmations and logout races", async () => {
  const owner = user();
  for (const invalid of [
    { ...confirmed, ilink_user_id: "" }, { ...confirmed, baseurl: "https://ilinkai.weixin.qq.com.invalid" },
    { status: "scaned_but_redirect", redirect_host: "bad.invalid" },
  ]) {
    const id = await owner.qr();
    response(invalid);
    expect((await owner.poll(id)).statusCode).toBe(502);
    expect(identity(owner.id, "wx")).toBeUndefined();
  }
  for (const cancel of [owner.cancel, () => app.piChannels.logout(owner.id)]) {
    const id = await owner.qr();
    const deferred = Promise.withResolvers<Response>();
    const entered = Promise.withResolvers<void>();
    request.mockImplementationOnce(() => { entered.resolve(); return deferred.promise; });
    const pending = owner.poll(id).then(res => res.statusCode);
    await entered.promise;
    const result = await cancel(id);
    if (result) expect(result.json().data).toEqual({ cancelled: true });
    deferred.resolve(Response.json(confirmed));
    expect(await pending).toBe(400);
    expect(identity(owner.id, "wx")).toBeUndefined();
  }
});

it("stops the active poll on logout and ignores late frames after unlink", async () => {
  const owner = user();
  const id = await owner.qr();
  response(confirmed);
  expect((await owner.poll(id)).statusCode).toBe(200);
  expect((await owner.bind()).statusCode).toBe(200);
  const { headers } = owner;
  const start = () => app.inject({ method: "POST", url: instance() + "/start", headers });
  const status = async () => (await app.inject({ url: instance(), headers })).json().data;
  const waitForPoll = () => {
    let observed: AbortSignal | undefined;
    request.mockImplementationOnce((_url, init) => {
      const signal = init!.signal!;
      observed = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve(Response.json({
        ret: 0, get_updates_buf: "late", msgs: [{
          from_user_id: "peer", message_type: 1, message_id: "late", context_token: "too-late",
          item_list: [{ type: 1, text_item: { text: "discard" } }],
        }],
      })), { once: true }));
    });
    return () => observed;
  };
  const first = waitForPoll();
  expect((await start()).statusCode).toBe(200);
  await vi.waitFor(() => expect(first()?.aborted).toBe(false));
  await app.piChannels.logout(owner.id);
  expect(first()?.aborted).toBe(true);
  expect((await status()).status).toBe("stopped");
  const saved = identity(owner.id, "wx")!;
  expect(read(owner.id, saved, "cursor")).toBeUndefined();
  expect(read(owner.id, saved, "context")).toBeUndefined();
  const second = waitForPoll();
  expect((await start()).statusCode).toBe(200);
  await vi.waitFor(() => expect(second()?.aborted).toBe(false));
  expect((await owner.unlink()).json().data.status).toBe("unbound");
  expect(second()?.aborted).toBe(true);
  expect(identity(owner.id, "wx")).toBeUndefined();
  expect(threadService.getMessages(owner.threadId, owner.id)).toEqual([]);
  expect((await start()).statusCode).toBe(404);
});

it("adds a login without removing the first confirmed bot or its thread", async () => {
  const owner = user();
  const first = await owner.qr();
  response({ ...confirmed, ilink_bot_id: "old-bot" });
  expect((await owner.poll(first)).statusCode).toBe(200);
  const link = await owner.bind({ instanceId: "old-bot" });
  expect(link.statusCode).toBe(200);
  const second = await owner.qr();
  response({ ...confirmed, ilink_bot_id: "added-bot", ilink_user_id: "second-peer" });
  expect((await owner.poll(second)).statusCode).toBe(200);
  const bindings = await app.inject({ url: bindingPath, headers: owner.headers });
  expect(bindings.json().data).toMatchObject([{ id: link.json().data.id, instanceId: "old-bot" }]);
});

it("starts a migrated login from the saved cursor without asking for a new QR", async () => {
  const { headers } = legacy;
  const started = Promise.withResolvers<void>();
  request.mockImplementationOnce((url, init) => {
    expect(String(url)).toContain("/getupdates");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer old-token");
    expect(JSON.parse(String(init?.body)).get_updates_buf).toBe("old-cursor");
    started.resolve();
    return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
  });
  try {
    expect((await app.inject({ method: "POST", url: instance("legacy") + "/start", headers })).statusCode).toBe(200);
    await started.promise;
  } finally {
    await app.piChannels.logout(legacy.id);
  }
});

it("replaces only the selected login and ignores revoked scans even after the server confirms", async () => {
  const owner = user();
  const other = user();
  const a = await owner.qr();
  const b = await owner.qr();
  const confirm = async (sessionId: string, bot: string) => {
    response({ ...confirmed, ilink_bot_id: bot, bot_token: "token-" + bot });
    return owner.poll(sessionId);
  };
  expect((await other.cancel(b)).json().data).toEqual({ cancelled: false });
  expect((await confirm(b, "b")).statusCode).toBe(200);
  expect((await confirm(a, "a")).statusCode).toBe(200);
  expect((await owner.cancel(a)).json().data).toEqual({ cancelled: false });
  const before = identities(owner.id);
  expect(before.map(id => id.bot)).toEqual(["a", "b"]);
  const headers = owner.headers;
  expect((await owner.bind({ instanceId: "a" })).statusCode).toBe(200);
  const bThread = threadService.createThread({ userId: owner.id }).id;
  const bLink = (await owner.bind({ instanceId: "b", threadId: bThread })).json().data;
  write(owner.id, before[1], "cursor", "cursor-b");
  expect((await app.inject({ url: instance("b"), headers: other.headers })).statusCode).toBe(404);
  expect((await other.unlink("b")).statusCode).toBe(404);
  expect((await app.inject({ method: "POST", url: base + "/qr", headers: other.headers,
    payload: { replaceBotId: "a" } })).statusCode).toBe(404);
  expect((await app.inject({ method: "DELETE", url: base, headers })).statusCode).toBe(404);
  expect((await confirm(await owner.qr("a"), "b")).statusCode).toBe(409);
  const denied = await owner.qr("a");
  response({ status: "binded_redirect" });
  expect((await owner.poll(denied)).json().data.status).toBe("already_bound");
  const blocked = await owner.qr("a");
  response({ ret: 35001 });
  const rejected = await owner.poll(blocked);
  expect(rejected.statusCode).toBe(502);
  expect(rejected.body).toContain("weixin_35001");
  expect(identities(owner.id)).toEqual(before);

  const old = await owner.qr("a");
  const late = Promise.withResolvers<Response>();
  const polling = Promise.withResolvers<void>();
  request.mockImplementationOnce(() => { polling.resolve(); return late.promise; });
  const stale = owner.poll(old).then(result => result.statusCode);
  await polling.promise;
  const fresh = await owner.qr("a");
  late.resolve(Response.json({ ...confirmed, ilink_bot_id: "late" }));
  expect(await stale).toBe(400);
  expect(identities(owner.id)).toEqual(before);
  expect((await confirm(fresh, "c")).statusCode).toBe(200);
  expect(identities(owner.id).map(id => id.bot)).toEqual(["b", "c"]);
  expect(listBindings(owner.id)).toEqual([bLink]);
  expect(read(owner.id, before[1], "cursor")).toBe("cursor-b");
  expect(() => read(owner.id, before[0], "credential")).toThrow();
  expect(read(owner.id, identity(owner.id, "c")!, "context")).toBeUndefined();

  const pending = await owner.qr("b");
  const removed = await app.inject({ method: "DELETE", url: bindingPath + "/" + bLink.id, headers });
  expect(removed.statusCode).toBe(200);
  expect((await owner.poll(pending)).statusCode).toBe(400);
  expect(identities(owner.id).map(id => id.bot)).toEqual(["c"]);
});
