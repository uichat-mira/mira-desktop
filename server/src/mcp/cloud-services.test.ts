import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { attachCloudServices, cloudToolsFor } from "./cloud-services.js";

const channel = "mira:application-services:v1";
const version = "2026-07-28";
const binding = "a".repeat(64);
const endpoint = "https://example.test/mcp";
const input = { type: "discover", id: "job", binding, ownerId: 7, endpoint, token: "instance-a.fixture.token" };
function fixture(supported = version, list?: () => Promise<void>) {
  const port = Object.assign(new EventEmitter(), { send: vi.fn(), connected: true });
  const calls: Array<{ method: string; auth: string | null; protocol: string | null;
    bodyVersion: string; url: string; redirect?: string }> = [];
  const registry = attachCloudServices(port as unknown as NodeJS.Process, async (url, init) => {
    const { method, params, id } = JSON.parse(String(init?.body));
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), method, auth: headers.get("authorization"),
      protocol: headers.get("mcp-protocol-version"), bodyVersion: params?._meta?.["io.modelcontextprotocol/protocolVersion"],
      redirect: init?.redirect });
    if (method === "tools/list") await list?.();
    const result = method === "server/discover" ? { supportedVersions: [supported], capabilities: { tools: {} } }
      : method === "tools/call" ? { content: [{ type: "text", text: "found" }] }
      : { tools: [{ name: "search", inputSchema: { type: "object" } }] };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  const post = (message: object) => port.emit("message", { channel, expiresAt: Date.now() + 60000, ...message });
  return { registry, calls, port, post };
}

it("uses Pi stateless discovery with the instance ticket without initialization, redirects or model calls", async () => {
  const { registry, port, calls, post } = fixture();
  expect(port.send).toHaveBeenCalledWith({ channel, type: "ready",
    capability: { type: "mcp", version, transport: "streamable-http" } });
  post(input);
  await vi.waitFor(() => expect(port.send).toHaveBeenCalledWith({ channel, type: "tools", id: "job", names: ["search"] }));
  expect(calls.map(c => c.method)).toEqual(["server/discover", "tools/list"]);
  for (const call of calls) expect(call).toMatchObject({
    url: endpoint, protocol: version, bodyVersion: version, auth: "Bearer " + input.token, redirect: "error",
  });
  expect(JSON.stringify(port.send.mock.calls)).not.toContain(input.token);
  expect(registry.toolsFor(8, binding)).toBeUndefined();
  const other = "b".repeat(64);
  post({ ...input, id: "job2", binding: other, token: "instance-b.fixture.token" });
  await vi.waitFor(() => expect(registry.toolsFor(7, other)).toHaveLength(1));
  expect(calls[2].auth).toBe("Bearer instance-b.fixture.token");
  expect(registry.toolsFor(7, binding)?.[0].projectedCapabilityId).not.toBe(registry.toolsFor(7, other)?.[0].projectedCapabilityId);
  post({ type: "retire", id: input.id });
  expect(registry.toolsFor(7, binding)).toBeUndefined();
  expect(registry.toolsFor(7, other)).toHaveLength(1);
  port.emit("disconnect");
  expect(registry.toolsFor(7, other)).toBeUndefined();
});

it("declines incompatible servers without legacy negotiation", async () => {
  const { registry, port, calls, post } = fixture("2025-11-25");
  post(input);
  await vi.waitFor(() => expect(port.send).toHaveBeenCalledWith({ channel, type: "failed", id: "job" }));
  expect(calls.map(c => c.method)).toEqual(["server/discover"]);
  expect(registry.toolsFor(7, binding)).toBeUndefined();
  registry.dispose();
});

it("ignores foreign channels, expired credentials and late tools after withdrawal", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { registry, port, calls, post } = fixture(version, () => gate);
  post({ ...input, channel: "mira:cloud-session:state:v1" });
  post({ ...input, expiresAt: Date.now() - 1 });
  expect(calls).toHaveLength(0);
  post(input);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  post({ type: "retire", id: input.id });
  release();
  await new Promise(resolve => setImmediate(resolve));
  expect(registry.toolsFor(7, binding)).toBeUndefined();
  expect(port.send).toHaveBeenCalledTimes(1);
  registry.dispose();
});

it("rotates only the matching credential, retaining the live tool and using the new ticket", async () => {
  const { registry, calls, port, post } = fixture();
  try {
    port.send.mockImplementation(m => {
      if (m.type === "check") post({type:"confirmed",id:m.id,requestId:m.requestId});
    });
    post({ ...input, allowAgent: true, scopes: ["read"], label: "Test" });
    await vi.waitFor(() => expect(cloudToolsFor(7)).toHaveLength(1));
    const [tool] = cloudToolsFor(7);
    const renewal = { type:"renew", id:input.id, binding, token:"renewed", expiresAt:Date.now()+300000 };
    post(renewal);
    post({ ...renewal, binding:"b".repeat(64), token:"other", expiresAt:renewal.expiresAt+1 });
    expect(cloudToolsFor(7)[0]).toBe(tool);
    const result = await tool.invoke({}, () => {});
    expect(result?.content).toEqual([{type:"text",text:"found"}]);
    await tool.check(() => {});
    expect(calls.map(c => c.method)).toEqual(["server/discover","tools/list","tools/list","tools/call"]);
    expect(calls.slice(2).map(c => c.auth)).toEqual(["Bearer renewed", "Bearer renewed"]);
    post({type:"retire",id:input.id});
    post(renewal);
    expect(tool.current()).toBe(false);
  } finally {
    registry.dispose();
  }
});
