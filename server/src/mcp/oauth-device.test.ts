import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderDirectory } from "@/agent/durable-runtime/directory";
import { estimateTextTokens } from "@/services/context-budget/token-estimator";
import { executeHarnessInvocation, resolveHarnessInvocationApproval } from "@/harness/invocations";
import { resetDatabaseClients } from "@/db";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { deviceGrant, slowDown } from "@/services/oauth-device.js";
import { cancelSignIn, finishSignIn, startSignIn } from "./oauth.js";
import { updateExternalMcpAccess, updateExternalMcpEnabled, resolveAgentEligibleExternalMcpCapabilities, checkedServerRow, discoverExternalMcpServer, importExternalMcpServers, revokeOAuth } from "./external.js";

const issuer = "https://auth.example.test";
const url = "https://tools.example.test/mcp/";
const oauth = { clientId: "desktop", flow: "device", issuer };
const config = { url, oauth, headers: { "X-MCP-Toolsets": "default,actions" } };
function add(entry: unknown = config) {
  return importExternalMcpServers({ disclaimerAccepted: true, servers: [{ name: "service", config: entry }] }, 11)[0]!;
}

const tools = ["issue_write", "issue_read", "get_file_contents", "pull_request_read", "actions_list", "get_job_logs"];
let effects: string[];
let grants: string[], devices: number, allowed: boolean, reject: boolean;
beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "file:" + createTimestampedTestArtifactPath("db", "mcp-device", ".sqlite"));
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", "d".repeat(40));
  effects = [];
  grants = [];
  devices = 0;
  allowed = true;
  reject = false;
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const target = String(input);
    const headers = new Headers(init.headers);
    const body = new URLSearchParams(String(init.body));
    if (target !== url) {
      expect(headers.has("x-mcp-toolsets")).toBe(false);
      expect(headers.has("authorization")).toBe(false);
      if (body.get("grant_type") !== "refresh_token") expect(init.redirect).toBe("error");
    }
    if (target.includes("oauth-protected-resource")) return Response.json({ resource: url, authorization_servers: [issuer] });
    if (target.includes("oauth-authorization-server")) return Response.json({
      issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
      grant_types_supported: allowed ? [deviceGrant, "refresh_token"] : ["authorization_code"],
      registration_endpoint: issuer + "/register", response_types_supported: ["code"],
      device_authorization_endpoint: issuer + "/device", code_challenge_methods_supported: ["S256"],
    });
    if (target === issuer + "/device") {
      devices++;
      expect(body.get("client_id")).toBe("desktop");
      expect(body.has("scope")).toBe(false);
      return Response.json({ device_code: "private-device", user_code: "CONFIRM", verification_uri: issuer + "/verify", expires_in: 90, interval: 1 });
    }
    if (target === issuer + "/token") {
      expect(body.get("client_id")).toBe("desktop");
      expect(body.has("client_secret")).toBe(false);
      grants.push(body.get("grant_type")!);
      if (reject) return Response.json({ error: "access_denied" }, { status: 400 });
      if (grants.length === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
      if (grants.length === 2) expect(body.get("device_code")).toBe("private-device");
      else expect(body.get("refresh_token")).toBe("private-refresh");
      return Response.json({ access_token: "private-" + grants.length, token_type: "bearer",
        expires_in: grants.length === 2 ? 1 : 3600, refresh_token: "private-refresh" });
    }
    if (target === url) {
      expect(headers.get("authorization")).toBe("Bearer private-3");
      expect(headers.get("x-mcp-toolsets")).toBe("default,actions");
      const { id, method, params } = JSON.parse(String(init.body));
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "tools/call") {
        if (params.name === "issue_write") effects.push(params.arguments.title);
        const denied = params.arguments.repo === "private";
        return Response.json({ jsonrpc: "2.0", id, result: { isError: denied,
          content: [{ type: "text", text: denied ? "Not Found" : JSON.stringify(effects) }] } });
      }
      return Response.json({ jsonrpc: "2.0", id, result: method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "demo", version: "1" } }
        : { tools: tools.map(name => ({ name, inputSchema: { type: "object" } })) } });
    }
    throw Error("Unexpected endpoint");
  });
});

afterEach(() => {
  resetDatabaseClients();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps device code private and uses Pi refresh after a restart", async () => {
  const id = add();
  const start = () => startSignIn(checkedServerRow(id, 11));
  const result = await start();
  expect(result).toMatchObject({ authorizationUrl: issuer + "/verify", userCode: "CONFIRM" });
  expect(JSON.stringify(result)).not.toContain("private-device");
  expect(() => checkedServerRow(id, 12)).toThrow();
  await finishSignIn(id, result.ticket);
  resetDatabaseClients();
  const server = await discoverExternalMcpServer(id, 11);
  expect(server.discoveredTools.map(t => t.name)).toEqual(tools);
  const write = server.discoveredTools[0]!.projectedCapabilityId;
  const read = server.discoveredTools[1]!.projectedCapabilityId;
  const eligible = (user: number) => resolveAgentEligibleExternalMcpCapabilities(user).map(t => t.id);
  expect(eligible(11)).not.toContain(write);
  updateExternalMcpAccess(id, { agentEnabled: true });
  updateExternalMcpEnabled(id, true);
  expect(eligible(11)).toContain(write);
  expect(eligible(12)).not.toContain(write);
  const offered = resolveAgentEligibleExternalMcpCapabilities(11).filter(t => t.id.startsWith("mcp:" + id + ":"));
  const summary = renderDirectory([offered[0]!.connector!], new Set(["read"]));
  expect(summary).toContain(id);
  expect(summary).not.toContain("issue_write");
  expect(offered.map(t => t.id)).toContain(write);
  const started = performance.now();
  const invoke = async (toolId: string, args: Record<string, string>, decision: "approved" | "rejected") => {
    const input = { userId: 11, toolId, args };
    const requested = await executeHarnessInvocation(input);
    expect(requested.status).toBe("awaiting_approval");
    const approval = { ...input, decision, invocationId: requested.id };
    const result = await resolveHarnessInvocationApproval(approval);
    await expect(resolveHarnessInvocationApproval(approval)).rejects.toThrow();
    return result.resumedInvocation;
  };
  expect(await invoke(write, { title: "denied" }, "rejected")).toBeNull();
  expect(effects).toEqual([]);
  expect((await invoke(write, { title: "approved-fixture" }, "approved"))?.status).toBe("completed");
  expect(effects).toEqual(["approved-fixture"]);
  expect(JSON.stringify(await invoke(read, { repo: "sample" }, "approved"))).toContain("approved-fixture");
  expect(JSON.stringify(await invoke(read, { repo: "private" }, "approved"))).toContain("Not Found");
  console.info("Device fixture", { initialTokens: estimateTextTokens(summary),
    writeSchemaTokens: estimateTextTokens(JSON.stringify(offered.find(t => t.id === write)!.inputSchema)),
    harnessBatchMs: Math.round(performance.now() - started), effects: effects.length });
  expect(grants).toEqual([deviceGrant, deviceGrant, "refresh_token"]);
  expect(JSON.stringify(checkedServerRow(id, 11))).not.toContain("private-");
  revokeOAuth(id, 11);
  expect(eligible(11)).not.toContain(write);
  expect(checkedServerRow(id, 11).secret_json).toBe("{}");
  const again = await start();
  const pending = finishSignIn(id, again.ticket);
  cancelSignIn(id, again.ticket);
  await expect(pending).rejects.toThrow();
  expect(devices).toBe(2);
  expect(grants).toHaveLength(3);
});

it("does not change grants or register clients on missing support or issuer mismatch", async () => {
  const id = add({ ...config, oauth: { ...oauth, issuer: "https://other.example.test" } });
  await expect(startSignIn(checkedServerRow(id, 11))).rejects.toThrow(/issuer/);
  allowed = false;
  await expect(startSignIn(checkedServerRow(add(), 11))).rejects.toThrow(/device flow/);
  expect(devices).toBe(0);
});

it("stops on denial and applies RFC 8628 slow_down increments", async () => {
  expect(slowDown(6, 7)).toBe(11);
  expect(slowDown(6, 15)).toBe(15);
  const id = add();
  reject = true;
  const result = await startSignIn(checkedServerRow(id, 11));
  await expect(finishSignIn(id, result.ticket)).rejects.toThrow(/denied/);
  expect(grants).toHaveLength(1);
  expect(checkedServerRow(id, 11).secret_json).toBe("{}");
});

it("rejects device clients with callback, client secret, dynamic registration or missing ID", () => {
  for (const partial of [{ callbackPort: 8080 }, { clientSecret: "bad" }, { clientRegistration: "dcr" }, { clientId: "" }])
    expect(() => add({ ...config, oauth: { ...oauth, ...partial } })).toThrow();
});
