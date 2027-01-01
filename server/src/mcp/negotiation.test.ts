import { expect, it } from "vitest";
import { StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { callFailure, createClient, negotiate } from "./client.js";

const latest = "2026-07-28";
const serverInfo = { name: "fixture", version: "1" };
const capabilities = { tools: {} };
const list = { tools: [{ name: "write", inputSchema: { type: "object" } }] };
const done = { content: [{ type: "text", text: "done" }] };

function fixture(version: string, scenario = "normal") {
  const count = { lists: 0, calls: 0, effects: 0 };
  const requests: { method: string; version: string | null; name: string | null }[] = [];
  const transport = new StreamableHttpTransport({
    url: "https://example.test/mcp",
    openGetStream: false,
    fetch: async (_, init) => {
      const { method, params, id } = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      requests.push({ method, version: headers.get("mcp-protocol-version"), name: headers.get("mcp-name") });
      const ok = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
      const reject = (code: number) => Response.json({
        jsonrpc: "2.0", id, error: { code, message: "rejected", data: { supportedVersions: [version] } },
      }, { status: 400 });
      if (method === "initialize") {
        if (version === latest || scenario === "no-common") return reject(-32022);
        return ok({ protocolVersion: version, serverInfo, capabilities });
      }
      if (method === "server/discover") {
        return ok({ supportedVersions: [version], capabilities, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo } });
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") {
        count.lists++;
        return ok(list);
      }
      if (method !== "tools/call") throw new Error("Unexpected request");
      count.calls++;
      if (scenario === "reject") return reject(-32021);
      if (scenario === "headers" && count.calls === 1) return reject(-32020);
      if (scenario === "input")
        return ok({ resultType: "input_required", inputRequests: { prompt: { method: "elicitation/create", params: {} } } });
      if (scenario === "continue" && params.requestState !== "confirmed")
        return ok({ resultType: "input_required", requestState: "confirmed" });
      count.effects++;
      return ok(done);
    },
  });
  return { transport, count, requests };
}

it.each(["2025-06-18", "2025-11-25", latest])("negotiates %s over HTTP and lists and invokes once", async version => {
  const { transport, requests, count } = fixture(version);
  const client = createClient(1500);
  try {
    await negotiate(client, transport);
    expect(client.protocolVersion).toBe(version);
    expect(await client.listTools()).toMatchObject(list.tools);
    expect(await client.callTool("write", {})).toMatchObject(done);
    expect(count).toEqual({ lists: 1, calls: 1, effects: 1 });
    expect(requests.map(r => r.method)).toEqual(["initialize", version === latest ? "server/discover" : "notifications/initialized", "tools/list", "tools/call"]);
    expect(requests.slice(-2).map(r => r.version)).toEqual([version, version]);
    if (version === latest) expect(requests.at(-1)?.name).toBe("write");
  } finally {
    await client.close();
  }
});

it.each(["initialize", "no-common"])("stops without a common version via %s", async scenario => {
  const { transport, count } = fixture("2099-01-01", scenario);
  const client = createClient(1500);
  try {
    await expect(negotiate(client, transport)).rejects.toThrow(/protocol version/);
    expect(count).toEqual({ lists: 0, calls: 0, effects: 0 });
  } finally {
    await client.close();
  }
});

it.each([
  ["reject", "external_mcp_rejected", 1, 1, 0],
  ["input", "external_mcp_input_required", 1, 1, 0],
  ["headers", "completed", 2, 2, 1],
  ["continue", "completed", 1, 2, 1],
] as const)("handles %s without repeating effects", async (scenario, code, lists, calls, effects) => {
  const { transport, count } = fixture(latest, scenario);
  const client = createClient(1500);
  try {
    await negotiate(client, transport);
    await client.listTools();
    const outcome = await client.callTool("write", {}).then(() => "completed", error => callFailure(error).code);
    expect(outcome).toBe(code);
    expect(count).toEqual({ lists, calls, effects });
  } finally {
    await client.close();
  }
});

it.each(["timeout", "disconnect"])("never replays after %s following a side effect", async scenario => {
  const { server, client: transport } = createInMemoryTransportPair();
  const client = createClient(150);
  const count = { calls: 0, effects: 0 };
  server.onMessage(async message => {
    if (!("method" in message) || !("id" in message)) return;
    const { id, method } = message;
    if (method === "initialize") {
      await server.send({ jsonrpc: "2.0", id, error: { code: -32022, message: "unsupported" } });
    } else if (method === "server/discover") {
      await server.send({ jsonrpc: "2.0", id, result: {
        supportedVersions: [latest], capabilities, _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
      } });
    } else if (method === "tools/list") {
      await server.send({ jsonrpc: "2.0", id, result: list });
    } else if (method === "tools/call") {
      count.calls++;
      count.effects++;
      if (scenario === "disconnect") await server.close();
    }
  });
  try {
    await server.start();
    await negotiate(client, transport);
    await client.listTools();
    const outcome = await client.callTool("write", {}).catch(callFailure);
    expect(outcome).toMatchObject({
      code: "external_mcp_outcome_uncertain",
      reason: scenario === "timeout" ? "Request timed out" : "Connection closed",
    });
    expect(count).toEqual({ calls: 1, effects: 1 });
  } finally {
    await client.close();
    await server.close();
  }
});
