// Isolated fake QQ Open Platform for Mira QQ channel tests. It speaks the
// real @tencent-connect/qqbot-nodejs wire protocol over loopback and is never
// imported by production code.
import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";

type TokenFailure = { code: number; message: string };
type SendFailure = { status?: number; body?: Record<string, unknown> };

export interface FakeQqApp {
  appId: string;
  appSecret: string;
  token: string;
  sessionId: string;
  seq: number;
  failToken: TokenFailure | null;
  failNextSend: SendFailure | null;
  dropNextSend: boolean;
  failNextTyping: boolean;
  uploadWait: (() => Promise<void>) | null;
  connections: { ws: WebSocket; identified: boolean; resumed: boolean; closed: boolean }[];
  events: any[];
  identifies: any[];
  resumes: any[];
  sends: { scope: "c2c" | "group"; targetId: string; body: Record<string, any>; at: number }[];
  typings: { scope: "c2c" | "group"; targetId: string; body: Record<string, any>; at: number }[];
  uploads: { scope: "c2c" | "group"; targetId: string; body: Record<string, any> }[];
  failedSends: { scope: "c2c" | "group"; targetId: string; body: Record<string, any> }[];
  gatewayRequests: string[];
}

export interface FakeQqMessageOptions {
  id: string;
  userId: string;
  content: string;
  groupOpenid?: string;
  extra?: Record<string, unknown>;
  author?: Record<string, unknown>;
  attachments?: Record<string, unknown>[];
}

function emptyApp(appId: string, appSecret: string, token?: string): FakeQqApp {
  return {
    appId, appSecret, token: token ?? `token-${appId}`, sessionId: `session-${appId}`,
    seq: 0, failToken: null, failNextSend: null, dropNextSend: false, failNextTyping: false,
    uploadWait: null,
    connections: [], events: [], identifies: [], resumes: [], sends: [], typings: [], uploads: [], failedSends: [], gatewayRequests: [],
  };
}

export async function createFakeQqServer() {
  const apps = new Map<string, FakeQqApp>();
  const byToken = new Map<string, FakeQqApp>();
  const addApp = (appId: string, appSecret: string, token?: string) => {
    const app = emptyApp(appId, appSecret, token);
    apps.set(appId, app);
    byToken.set(app.token, app);
    return app;
  };

  function json(res: http.ServerResponse, status: number, data: unknown) {
    const raw = JSON.stringify(data);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) });
    res.end(raw);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString("utf8");
      const auth = req.headers.authorization ?? "";
      const appFromToken = () => byToken.get(auth.replace(/^QQBot\s+/, "").trim());

      if (req.method === "POST" && url.pathname === "/app/getAppAccessToken") {
        const body = JSON.parse(raw || "{}") as { appId?: string; clientSecret?: string };
        const app = apps.get(String(body.appId ?? ""));
        if (app?.failToken) return json(res, 200, app.failToken);
        if (!app || body.clientSecret !== app.appSecret) return json(res, 200, { code: 100016, message: "invalid appid or secret" });
        return json(res, 200, { access_token: app.token, expires_in: 7200 });
      }
      if (req.method === "GET" && url.pathname === "/gateway") {
        const app = appFromToken();
        if (!app) return json(res, 401, { message: "AccessToken无效或过期", code: 11244, err_code: 40011027 });
        app.gatewayRequests.push(auth);
        return json(res, 200, { url: wsUrl });
      }
      const messageMatch = req.method === "POST" && url.pathname.match(/^\/v2\/(users|groups)\/([^/]+)\/messages$/);
      if (messageMatch) {
        const app = appFromToken();
        if (!app) return json(res, 401, { message: "AccessToken无效或过期", code: 11244, err_code: 40011027 });
        const body = JSON.parse(raw || "{}") as Record<string, any>;
        const scope = messageMatch[1] === "users" ? "c2c" as const : "group" as const;
        const targetId = messageMatch[2];
        // msg_type=6 is input_notify (transient typing status), not a chat message.
        if (body.msg_type === 6) {
          if (app.failNextTyping) {
            app.failNextTyping = false;
            return json(res, 503, { message: "typing temporarily unavailable", err_code: 100001 });
          }
          app.typings.push({ scope, targetId, body, at: Date.now() });
          return json(res, 200, { ext_info: { ref_idx: `typing-${app.typings.length}` } });
        }
        if (app.dropNextSend) {
          app.dropNextSend = false;
          app.failedSends.push({ scope, targetId, body });
          req.socket.destroy();
          return;
        }
        if (app.failNextSend) {
          const failure = app.failNextSend;
          app.failNextSend = null;
          app.failedSends.push({ scope, targetId, body });
          return json(res, failure.status ?? 200, failure.body ?? { message: "fixture failure" });
        }
        app.sends.push({ scope, targetId, body, at: Date.now() });
        return json(res, 200, { id: `out-${app.sends.length}`, timestamp: new Date().toISOString() });
      }
      const uploadMatch = req.method === "POST" && url.pathname.match(/^\/v2\/(users|groups)\/([^/]+)\/files$/);
      if (uploadMatch) {
        const app = appFromToken();
        if (!app) return json(res, 401, { message: "AccessToken无效或过期", code: 11244, err_code: 40011027 });
        const body = JSON.parse(raw || "{}") as Record<string, any>;
        const scope = uploadMatch[1] === "users" ? "c2c" as const : "group" as const;
        app.uploads.push({ scope, targetId: uploadMatch[2], body });
        const n = app.uploads.length;
        if (app.uploadWait) await app.uploadWait();
        return json(res, 200, { file_uuid: `file-uuid-${n}`, file_info: `file-info-${n}`, ttl: 3600 });
      }
      return json(res, 404, { message: "unknown fixture route", path: url.pathname, method: req.method });
    } catch (error) {
      return json(res, 500, { message: String((error as Error)?.stack ?? error) });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    if (req.url !== "/ws") { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });

  function sendPacket(ws: WebSocket, packet: unknown) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(packet));
  }
  function nextSeq(app: FakeQqApp) {
    app.seq += 1;
    return app.seq;
  }

  wss.on("connection", (ws) => {
    const conn = { ws, identified: false, resumed: false, closed: false, appId: "" as string };
    ws.on("close", () => { conn.closed = true; });
    sendPacket(ws, { op: 10, d: { heartbeat_interval: 30_000 } });
    ws.on("message", (raw) => {
      let packet: any;
      try { packet = JSON.parse(String(raw)); } catch { return; }
      if (packet.op === 2 || packet.op === 6) {
        const token = String(packet.d?.token ?? "").replace(/^QQBot\s+/, "").trim();
        const app = byToken.get(token);
        if (!app) { sendPacket(ws, { op: 9, d: false }); return; }
        conn.appId = app.appId;
        app.connections.push(conn);
        if (packet.op === 2) {
          conn.identified = true;
          app.identifies.push(packet.d);
          sendPacket(ws, {
            op: 0, s: nextSeq(app), t: "READY", id: `ready-${conn.appId}-${app.connections.length}`,
            d: { version: 1, session_id: app.sessionId, user: { id: app.appId, username: "fixture-bot", bot: true }, shard: [0, 0] },
          });
        } else {
          app.resumes.push(packet.d);
          if (packet.d.session_id !== app.sessionId) { sendPacket(ws, { op: 9, d: false }); return; }
          conn.resumed = true;
          for (const event of app.events) if (event.s > Number(packet.d.seq ?? 0)) sendPacket(ws, event);
          sendPacket(ws, { op: 0, s: nextSeq(app), t: "RESUMED", id: `resumed-${conn.appId}-${app.connections.length}`, d: "" });
        }
      } else if (packet.op === 1) {
        sendPacket(ws, { op: 11 });
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const wsUrl = `ws://127.0.0.1:${address.port}/ws`;

  function dispatch(appId: string, type: string, data: unknown, options: { id?: string } = {}) {
    const app = apps.get(appId);
    if (!app) throw new Error("fake QQ app not found");
    const packet = { op: 0, s: nextSeq(app), t: type, id: options.id ?? `event-${app.seq}`, d: data };
    app.events.push(packet);
    for (const conn of app.connections) {
      if (!conn.closed && conn.ws.readyState === conn.ws.OPEN && (conn.identified || conn.resumed)) sendPacket(conn.ws, packet);
    }
    return packet;
  }

  function c2cMessage(appId: string, o: FakeQqMessageOptions) {
    const app = apps.get(appId);
    if (!app) throw new Error("fake QQ app not found");
    return {
      id: o.id,
      author: o.author ?? { id: o.userId, user_openid: o.userId, username: "Test QQ User", bot: false },
      content: o.content,
      timestamp: new Date().toISOString(),
      message_type: 0,
      message_scene: { source: "default", ext: [] },
      ...(o.attachments ? { attachments: o.attachments } : {}),
      ...(o.extra ?? {}),
    };
  }

  function groupAtMessage(appId: string, o: FakeQqMessageOptions & { groupOpenid: string }) {
    if (!apps.has(appId)) throw new Error("fake QQ app not found");
    return {
      id: o.id,
      author: o.author ?? { id: o.userId, member_openid: o.userId, username: "Test QQ Member", member_role: "member", bot: false },
      content: o.content,
      group_openid: o.groupOpenid,
      timestamp: new Date().toISOString(),
      message_type: 0,
      message_scene: { source: "default", ext: [] },
      ...(o.attachments ? { attachments: o.attachments } : {}),
      ...(o.extra ?? {}),
    };
  }

  return {
    apps, addApp, baseUrl, wsUrl, dispatch, c2cMessage, groupAtMessage,
    openConnections(appId: string) {
      return apps.get(appId)?.connections.filter(c => !c.closed && c.ws.readyState === c.ws.OPEN).length ?? 0;
    },
    closeAppSocket(appId: string, code = 4009, reason = "fixture-drop") {
      const app = apps.get(appId);
      const conn = app?.connections.filter(c => c.ws.readyState === c.ws.OPEN).at(-1);
      if (!conn) throw new Error(`no open fixture connection for ${appId}`);
      conn.ws.close(code, reason);
    },
    terminateAppSocket(appId: string) {
      const app = apps.get(appId);
      const conn = app?.connections.filter(c => c.ws.readyState === c.ws.OPEN).at(-1);
      if (!conn) throw new Error(`no open fixture connection for ${appId}`);
      conn.ws.terminate();
    },
    async close() {
      for (const app of apps.values()) for (const conn of app.connections) { try { conn.ws.terminate(); } catch {} }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type FakeQqServer = Awaited<ReturnType<typeof createFakeQqServer>>;

export async function waitForValue<T>(predicate: () => T | Promise<T>, options: { timeout?: number; interval?: number; label?: string } = {}): Promise<T> {
  const timeout = options.timeout ?? 5000;
  const interval = options.interval ?? 10;
  const start = Date.now();
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${options.label ?? "condition"}`);
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}
