import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdapterContext, InboundMessage, OutboundMessage } from "@ui-chat-mira/pi-channel";
import { createFakeQqServer, waitForValue } from "@/test-support/fake-qq-server.js";
import {
  classifyQqConnectError, createQqInstanceState, qqAdapter, type QqAdapterConfig, type QqInstanceState,
} from "./channel-adapter.js";

const servers: Awaited<ReturnType<typeof createFakeQqServer>>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function setup(options: {
  appId?: string; appSecret?: string; state?: QqInstanceState; fetchImpl?: typeof fetch; onReceive?: (msg: InboundMessage) => Promise<void> | void;
} = {}) {
  const appId = options.appId ?? "qq-test-app";
  const appSecret = options.appSecret ?? "qq-test-secret";
  const server = await createFakeQqServer();
  servers.push(server);
  server.addApp(appId, appSecret);
  const state = options.state ?? createQqInstanceState();
  const received: InboundMessage[] = [];
  const disconnects: string[] = [];
  const abort = new AbortController();
  let onReceive = options.onReceive;
  const ctx: AdapterContext = {
    instance: { accountId: "42", channel: "qq", instanceId: appId, enabled: true, credentialRef: "fixture" },
    signal: abort.signal,
    getCredential: async () => appSecret,
    readState: async () => undefined,
    writeState: async () => {},
    receive: async (message) => {
      received.push(message);
      if (onReceive) await onReceive(message);
    },
    disconnect: (reason) => { if (reason) disconnects.push(reason); },
  };
  const config: QqAdapterConfig = {
    state,
    baseUrl: server.baseUrl,
    tokenBaseUrl: server.baseUrl,
    fetchImpl: options.fetchImpl,
    connectTimeoutMs: 4000,
  };
  const adapter = qqAdapter(config);
  return { server, state, ctx, received, disconnects, adapter, abort, appId, appSecret, setOnReceive: (fn: typeof onReceive) => { onReceive = fn; } };
}

function reply(message: InboundMessage, deliveryId: string, text: string, overrides: Partial<OutboundMessage> = {}): OutboundMessage {
  return {
    deliveryId, replyTo: message.eventId, target: message.target, text, ...overrides,
  };
}

describe("MPC-19 QQ ChannelAdapter (fake platform + real official SDK)", () => {
  it("receives C2C text, tags the passive anchor, sends text and image/file with stable msg_seq", async () => {
    const s = await setup();
    const conn = await s.adapter.connect(s.ctx);
    try {
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, { id: "c2c-1", userId: "user-openid-1", content: "hello" }));
      await waitForValue(() => s.received.length === 1, { label: "inbound message" });
      const inbound = s.received[0];
      expect(inbound).toMatchObject({
        eventId: "c2c-1", senderId: "user-openid-1", text: "hello",
        target: { kind: "direct", chatId: "user-openid-1" }, standaloneText: true,
      });
      expect(s.server.apps.get(s.appId)!.identifies[0]).toMatchObject({ intents: 1 << 25, shard: [0, 1] });

      const first = await conn.send(reply(inbound, "reply:c2c-1", "pong"));
      expect(first).toMatchObject({ status: "accepted" });
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 1, { label: "first send" });
      const send0 = s.server.apps.get(s.appId)!.sends[0];
      expect(send0.scope).toBe("c2c");
      expect(send0.targetId).toBe("user-openid-1");
      expect(send0.body).toMatchObject({ msg_type: 0, content: "pong", msg_id: "c2c-1" });
      expect(typeof send0.body.msg_seq).toBe("number");

      const retry = await conn.send(reply(inbound, "reply:c2c-1", "pong"));
      expect(retry).toMatchObject({ status: "accepted" });
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 2, { label: "retry send" });
      expect(s.server.apps.get(s.appId)!.sends[1].body.msg_seq).toBe(send0.body.msg_seq);

      const image = await conn.send(reply(inbound, "file-1-0", "caption", {
        attachments: [{ name: "photo.png", mediaType: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) }],
      }));
      expect(image.status).toBe("accepted");
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 3, { label: "image send" });
      expect(s.server.apps.get(s.appId)!.uploads[0].body).toMatchObject({ file_type: 1, srv_send_msg: false });
      expect(s.server.apps.get(s.appId)!.sends[2].body).toMatchObject({
        msg_type: 7, msg_id: "c2c-1", content: "caption", media: { file_info: "file-info-1" },
      });

      const file = await conn.send(reply(inbound, "file-2-0", "", {
        attachments: [{ name: "report.pdf", mediaType: "application/pdf", bytes: new Uint8Array([1, 2, 3]) }],
      }));
      expect(file.status).toBe("accepted");
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 4, { label: "file send" });
      expect(s.server.apps.get(s.appId)!.uploads[1].body).toMatchObject({ file_type: 4, srv_send_msg: false });
      expect(s.server.apps.get(s.appId)!.sends[3].body).toMatchObject({
        msg_type: 7, msg_id: "c2c-1", media: { file_info: "file-info-2" },
      });
    } finally {
      await conn.close();
    }
  });

  it("enforces per-message passive reply quota (C2C 4, group 5) without switching to active", async () => {
    const s = await setup();
    const conn = await s.adapter.connect(s.ctx);
    try {
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, { id: "quota-c2c", userId: "u1", content: "ask" }));
      await waitForValue(() => s.received.length === 1);
      const m = s.received[0];
      for (let i = 0; i < 4; i++) {
        expect((await conn.send(reply(m, `quota-text-${i}`, `part ${i}`))).status).toBe("accepted");
      }
      const over = await conn.send(reply(m, "quota-text-4", "part 4"));
      expect(over).toEqual({ status: "failed", code: "qq_passive_reply_limit", retryable: false });
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 4);
      expect(s.server.apps.get(s.appId)!.sends).toHaveLength(4);

      s.server.dispatch(s.appId, "GROUP_AT_MESSAGE_CREATE", s.server.groupAtMessage(s.appId, { id: "group-1", userId: "member-1", groupOpenid: "group-openid-1", content: "hi bot" }));
      await waitForValue(() => s.received.length === 2);
      const group = s.received[1];
      expect(group.target).toEqual({ kind: "group", chatId: "group-openid-1" });
      expect(group.mentioned).toBe(true);
      for (let i = 0; i < 5; i++) {
        expect((await conn.send(reply(group, `quota-group-${i}`, `group part ${i}`))).status).toBe("accepted");
      }
      expect(await conn.send(reply(group, "quota-group-5", "group part 5")))
        .toEqual({ status: "failed", code: "qq_passive_reply_limit", retryable: false });
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 9);
      expect(s.server.apps.get(s.appId)!.sends.filter(x => x.scope === "group").map(x => x.body.msg_id)).toEqual(Array(5).fill("group-1"));
    } finally {
      await conn.close();
    }
  });

  it("serves parts after the first via the delivery base id and never falls back to the newest chat message", async () => {
    const s = await setup();
    const conn = await s.adapter.connect(s.ctx);
    try {
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, { id: "message-A", userId: "u1", content: "A" }));
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, { id: "message-B", userId: "u1", content: "B" }));
      await waitForValue(() => s.received.length === 2);
      const A = s.received.find(m => m.eventId === "message-A")!;
      const B = s.received.find(m => m.eventId === "message-B")!;
      const base = "e".repeat(64);
      // A's result arrives AFTER B was received.
      expect((await conn.send({ ...reply(A, `${base}-0`, "A part 0") })).status).toBe("accepted");
      expect((await conn.send({ deliveryId: `${base}-1`, target: A.target, text: "A part 1" })).status).toBe("accepted");
      // A later message for unanchored delivery is active, not silently attached to B.
      const active = await conn.send({ deliveryId: "f".repeat(64) + "-0", target: A.target, text: "not a reply" });
      expect(active).toEqual({ status: "failed", code: "qq_active_not_supported", retryable: false });
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 2);
      const sends = s.server.apps.get(s.appId)!.sends;
      expect(sends.map(x => x.body.msg_id)).toEqual(["message-A", "message-A"]);
      expect(new Set(sends.map(x => x.body.msg_seq)).size).toBe(2);
      // B remains an independent anchor for its own reply.
      expect((await conn.send(reply(B, "reply:B", "B answer"))).status).toBe("accepted");
      await waitForValue(() => s.server.apps.get(s.appId)!.sends.length === 3);
      expect(s.server.apps.get(s.appId)!.sends[2].body.msg_id).toBe("message-B");
    } finally {
      await conn.close();
    }
  });

  it("drops group messages without an explicit bot mention and keeps group targets isolated", async () => {
    const s = await setup();
    const conn = await s.adapter.connect(s.ctx);
    try {
      s.server.dispatch(s.appId, "GROUP_MESSAGE_CREATE", s.server.groupAtMessage(s.appId, {
        id: "group-unmentioned", userId: "member-1", groupOpenid: "G1", content: "chatter", extra: { mentions: [] },
      }));
      s.server.dispatch(s.appId, "GROUP_AT_MESSAGE_CREATE", s.server.groupAtMessage(s.appId, {
        id: "group-mentioned", userId: "member-1", groupOpenid: "G1", content: "@bot hi",
      }));
      await waitForValue(() => s.received.length === 1);
      expect(s.received[0].eventId).toBe("group-mentioned");
      // FULL-mode event with an explicit `mentions[].is_you` also counts as @.
      s.server.dispatch(s.appId, "GROUP_MESSAGE_CREATE", s.server.groupAtMessage(s.appId, {
        id: "group-full-mentioned", userId: "member-2", groupOpenid: "G2", content: "hi",
        extra: { mentions: [{ id: "bot", is_you: true, member_openid: "bot", member_role: "member" }] },
      }));
      await waitForValue(() => s.received.length === 2);
      expect(s.received[1].target).toEqual({ kind: "group", chatId: "G2" });
      expect(s.received[1].mentioned).toBe(true);
    } finally {
      await conn.close();
    }
  });

  it("downloads only lazy supported attachments from QQ media hosts and maps HTTP/size failures", async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("ok")) return new Response(new Uint8Array([9, 8, 7]), { status: 200, headers: { "content-type": "image/png" } });
      if (url.includes("big")) return new Response(new Uint8Array(10), { status: 200, headers: { "content-length": String(1024 * 1024 * 1024) } });
      if (url.includes("gone")) return new Response("gone", { status: 404 });
      return new Response("nope", { status: 403 });
    }) as unknown as typeof fetch;
    const s = await setup({ fetchImpl });
    const conn = await s.adapter.connect(s.ctx);
    try {
      const base = "https://multimedia.nt.qq.com.cn/download?fileid=";
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, {
        id: "att-1", userId: "u1", content: "", attachments: [
          { content_type: "image/png", filename: "photo.png", url: base + "ok", size: 3 },
          { content_type: "video/mp4", filename: "clip.mp4", url: base + "video", size: 10 },
          { content_type: "file", filename: "../../evil.txt", url: base + "ok", size: 3 },
          { content_type: "image/png", filename: "outside.png", url: "https://example.com/x.png", size: 1 },
        ],
      }));
      await waitForValue(() => s.received.length === 1);
      const inbound = s.received[0];
      expect(inbound.text).toBeUndefined();
      expect(inbound.attachments?.length).toBe(2); // one image + one file, unsafe URL/video dropped
      expect(fetchImpl).not.toHaveBeenCalled(); // downloads are lazy until the host permits them
      const ok = await inbound.attachments![0].download!(new AbortController().signal);
      expect(ok).toMatchObject({ name: "photo.png", mediaType: "image/png" });
      if (typeof ok !== "string") expect(Array.from(ok.bytes)).toEqual([9, 8, 7]);
      const badName = await inbound.attachments![1].download!(new AbortController().signal);
      expect(badName).toMatchObject({ name: "file.txt", mediaType: "text/plain" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // Separate messages for failure mapping; size check happens before fetch.
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, {
        id: "att-2", userId: "u1", content: "", attachments: [{ content_type: "file", filename: "big.bin", url: base + "big", size: 10 }],
      }));
      await waitForValue(() => s.received.length === 2);
      expect(await s.received[1].attachments![0].download!(new AbortController().signal)).toBe("attachment_too_large");
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, {
        id: "att-3", userId: "u1", content: "", attachments: [{ content_type: "file", filename: "gone.bin", url: base + "gone", size: 10 }],
      }));
      await waitForValue(() => s.received.length === 3);
      expect(await s.received[2].attachments![0].download!(new AbortController().signal)).toBe("attachment_expired");
    } finally {
      await conn.close();
    }
  });

  it("maps send errors to explicit retryable/non-retryable/unknown results and keeps failed uploads out of sends", async () => {
    const s = await setup();
    const conn = await s.adapter.connect(s.ctx);
    try {
      s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, { id: "err-1", userId: "u1", content: "go" }));
      await waitForValue(() => s.received.length === 1);
      const m = s.received[0];
      const app = s.server.apps.get(s.appId)!;
      app.failNextSend = { status: 500, body: { message: "server busy" } };
      expect(await conn.send(reply(m, "err-rate", "one"))).toEqual({ status: "failed", code: "qq_rate_limited", retryable: true });
      app.failNextSend = { status: 200, body: { err_code: 40034005, message: "msg expired" } };
      expect(await conn.send(reply(m, "err-expired", "two"))).toEqual({ status: "failed", code: "qq_reply_expired", retryable: false });
      app.dropNextSend = true;
      expect(await conn.send(reply(m, "err-drop", "three"))).toEqual({ status: "unknown", code: "no_receipt" });
      expect(app.sends).toHaveLength(0);
      // 3 attempts used 3 unique sequences; the 4th remains allowed.
      expect((await conn.send(reply(m, "err-ok", "four"))).status).toBe("accepted");
    } finally {
      await conn.close();
    }
  });

  it("exposes classified connect failures and disconnected events", async () => {
    const s = await setup();
    s.server.apps.get(s.appId)!.failToken = { code: 100016, message: "invalid appid or secret" };
    await expect(s.adapter.connect(s.ctx)).rejects.toThrow();
    expect(s.disconnects.at(-1)).toBe("unauthorized");

    s.server.apps.get(s.appId)!.failToken = null;
    const s2 = await setup();
    const conn = await s2.adapter.connect(s2.ctx);
    try {
      expect(s2.disconnects).toEqual([]);
      s2.server.closeAppSocket(s2.appId, 4004);
      await waitForValue(() => s2.disconnects.length > 0);
      expect(s2.disconnects.at(-1)).toBe("unauthorized");
    } finally {
      await conn.close();
    }
    expect(classifyQqConnectError({ closeCode: 4915 })).toBe("forbidden");
    expect(classifyQqConnectError(new Error("Network error getting access_token: fetch failed"))).toBe("network");
    expect(classifyQqConnectError(new Error("Cannot read properties"))).toBe("configuration");
  });

  it("reuses committed state across a replaced connection and keeps uncommitted receives replayable", async () => {
    const state = createQqInstanceState();
    const server = await createFakeQqServer();
    servers.push(server);
    server.addApp("state-app", "state-secret");
    const received: InboundMessage[] = [];
    let currentAbort = new AbortController();
    let allowReceive = true;
    let pendingReceive = Promise.withResolvers<void>();
    const makeCtx = (): AdapterContext => {
      currentAbort = new AbortController();
      const signal = currentAbort.signal;
      return {
        instance: { accountId: "42", channel: "qq", instanceId: "state-app", enabled: true, credentialRef: "fixture" },
        signal,
        getCredential: async () => "state-secret",
        readState: async () => undefined,
        writeState: async () => {},
        receive: async (message) => {
          received.push(message);
          if (!allowReceive) await pendingReceive.promise;
        },
        disconnect: () => {},
      };
    };
    const adapter = qqAdapter({ state, baseUrl: server.baseUrl, tokenBaseUrl: server.baseUrl, connectTimeoutMs: 4000 });
    const first = await adapter.connect(makeCtx());
    allowReceive = false;
    server.dispatch("state-app", "C2C_MESSAGE_CREATE", server.c2cMessage("state-app", { id: "held-1", userId: "u1", content: "hold" }));
    await waitForValue(() => received.length === 1);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(state.committedSession?.lastSeq ?? 0).toBeLessThan(2);
    // Abort the in-flight receive and close the connection as the host does on a drop.
    currentAbort.abort();
    pendingReceive.reject(new Error("aborted"));
    await first.close();
    // Simulate the host's next attempt with a new AdapterContext/connection.
    allowReceive = true;
    const reconnected = await adapter.connect(makeCtx());
    try {
      await waitForValue(() => server.apps.get("state-app")!.resumes.length === 1, { label: "RESUME", timeout: 4000 });
      expect(server.apps.get("state-app")!.resumes[0]).toMatchObject({ session_id: "session-state-app" });
      expect(server.apps.get("state-app")!.resumes[0].seq).toBeLessThan(2);
      await waitForValue(() => received.length === 2, { label: "replayed receive" });
      expect(received[1].eventId).toBe("held-1");
      expect(state.committedSession?.lastSeq).toBeGreaterThanOrEqual(2);
      // Anchor created before the first receive remains usable after reconnect.
      const r = await reconnected.send({ deliveryId: "reply:held-1", replyTo: "held-1", target: { kind: "direct", chatId: "u1" }, text: "after reconnect" });
      expect(r.status).toBe("accepted");
    } finally {
      await reconnected.close();
    }
  });

  it("rechecks message.isCurrent, close and abort after uploadMedia before sendRaw", async () => {
    for (const mode of ["revoke", "abort", "close"] as const) {
      const s = await setup();
      const conn = await s.adapter.connect(s.ctx);
      try {
        s.server.dispatch(s.appId, "C2C_MESSAGE_CREATE", s.server.c2cMessage(s.appId, {
          id: `upload-${mode}`, userId: "u1", content: "send an attachment",
        }));
        await waitForValue(() => s.received.length === 1, { label: `inbound for ${mode}` });
        const inbound = s.received[0];
        let allowed = true;
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const app = s.server.apps.get(s.appId)!;
        app.uploadWait = async () => { started.resolve(); await release.promise; };
        const outcome = conn.send({
          deliveryId: `upload-${mode}-0`, replyTo: inbound.eventId, target: inbound.target,
          text: "", attachments: [{ name: "report.pdf", mediaType: "application/pdf", bytes: new Uint8Array([1, 2, 3]) }],
          isCurrent: () => allowed,
        });
        await started.promise;
        // The upload is already accepted by the platform when authorization changes.
        expect(app.uploads).toHaveLength(1);
        expect(app.sends).toHaveLength(0);
        if (mode === "revoke") allowed = false;
        if (mode === "abort") s.abort.abort();
        if (mode === "close") await conn.close();
        release.resolve();
        expect(await outcome).toEqual({
          status: "failed", code: mode === "revoke" ? "revoked" : "disconnected", retryable: false,
        });
        expect(app.sends).toHaveLength(0);
        await new Promise(resolve => setTimeout(resolve, 30));
        expect(app.sends).toHaveLength(0);
      } finally {
        await conn.close();
      }
    }
  });
});
