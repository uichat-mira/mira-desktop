import Fastify from "fastify";
import fastifyWebsocket from "@fastify/websocket";
import crypto from "node:crypto";
import { Agent } from "node:http";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/db/auth.db.js", () => ({
  verifyAccessToken: (token: unknown) => token === "webbridge-test" ? { id: 12345 } : null,
}));

type DirectWebSocket = new (url: string, options: { agent: Agent }) => WebSocket;

const connect = async (url: string, Socket: DirectWebSocket, agent: Agent) => {
  const socket = new Socket(url, { agent });
  const received: Record<string, unknown>[] = [];
  socket.addEventListener("message", (event) => received.push(JSON.parse(String(event.data))));
  await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.OPEN));
  return {
    socket,
    received,
    send: (message: Record<string, unknown>) => socket.send(JSON.stringify(message)),
    next: async (predicate: (message: Record<string, unknown>) => boolean) => {
      await vi.waitFor(() => expect(received.some(predicate)).toBe(true));
      return received.splice(received.findIndex(predicate), 1)[0];
    },
  };
};

describe("WebBridge retired capability boundary", () => {
  it("relays only the general tool surface and keeps clipping controls separate", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    // Never bind or remove the actual Desktop Native Messaging endpoint.
    vi.stubEnv("UI_CHAT_WEBBRIDGE_PIPE", process.platform === "win32"
      ? `\\\\.\\pipe\\mira-webbridge-test-${suffix}`
      : path.resolve(process.cwd(), "..", ".test-artifact", `wb-${suffix}.sock`));
    const app = Fastify();
    const sockets: WebSocket[] = [];
    const agent = new Agent();
    try {
      const { default: webbridgeRoute, invokeWebBridge } = await import("./webbridge.js");
      await app.register(fastifyWebsocket);
      await app.register(webbridgeRoute);
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      const url = address.replace(/^http/, "ws") + "/webbridge";
      // Use the same ws implementation as Fastify, with a direct loopback agent.
      const Socket = app.websocketServer.options.WebSocket as unknown as DirectWebSocket;
      const extension = await connect(url, Socket, agent);
      sockets.push(extension.socket);
      const tools = ["look", "browse", "act", "transfer"];
      const capabilities = [...tools, "clip_rules"];
      const hello = { type: "hello", version: 1, accessToken: "webbridge-test" };
      extension.send({
        ...hello,
        client: "mira-webbridge-extension",
        extensionVersion: "0.107.1",
        tools: [...tools, "expert.connect"].map((name) => ({ name })),
        capabilities: [...capabilities, "external_expert"],
      });
      const extensionAck = await extension.next((message) => message.type === "hello_ack");
      expect(extensionAck.capabilities).toEqual(capabilities);
      expect(extensionAck.tools).toEqual(tools.map((name) => ({ name })));

      const ui = await connect(url, Socket, agent);
      sockets.push(ui.socket);
      ui.send({ ...hello, client: "mira-webbridge-ui" });
      const uiAck = await ui.next((message) => message.type === "hello_ack");
      expect(uiAck.capabilities).toEqual(capabilities);
      expect(uiAck.extensionConnected).toBe(true);

      for (const tool of ["expert.connect", "expert.send_message"]) {
        ui.send({ type: "request", id: tool, tool, params: {} });
        expect(await ui.next((message) => message.id === tool)).toMatchObject({
          ok: false, error: { code: "UNSUPPORTED_TOOL", retryable: false },
        });
        await expect(invokeWebBridge({ userId: 12345, tool, params: {} }))
          .rejects.toMatchObject({ code: "UNSUPPORTED_TOOL" });
      }

      for (const tool of tools) {
        const params = { mode: "test" };
        ui.send({ type: "request", id: tool, tool, params });
        const forwarded = await extension.next((message) => message.type === "request" && message.tool === tool);
        expect(forwarded.params).toEqual(params);
        extension.send({ type: "response", id: forwarded.id, ok: true, result: { tool } });
        expect(await ui.next((message) => message.id === tool)).toMatchObject({
          ok: true, result: { tool },
        });
      }
      const invocation = invokeWebBridge({ userId: 12345, tool: "look", params: { mode: "page" } });
      const forwarded = await extension.next((message) => message.type === "request" && message.tool === "look");
      extension.send({ type: "response", id: forwarded.id, ok: true, result: { title: "Page" } });
      await expect(invocation).resolves.toEqual({ title: "Page" });

      for (const command of ["clip_rules_get", "clip_rules_set", "clip_region_pick"]) {
        ui.send({ type: "control", id: command, command });
        const control = await extension.next((message) => message.type === "control" && message.command === command);
        extension.send({ type: "response", id: control.id, ok: true, result: {} });
        expect(await ui.next((message) => message.id === command)).toMatchObject({ ok: true });
      }
      expect(extension.received.filter((message) => message.type === "request")).toEqual([]);
    } finally {
      for (const socket of sockets) socket.close();
      await app.close();
      agent.destroy();
      vi.unstubAllEnvs();
    }
  });
});
