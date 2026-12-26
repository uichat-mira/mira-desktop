import http from "node:http";
import { it, expect, vi } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { executeHarnessInvocation } from "@/harness/invocations";
import { getToolImplementation } from "@/harness/registry";
import { resetDatabaseClients } from "@/db";
import { readOAuthOptions } from "./oauth-options.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { cancelSignIn, startSignIn, finishSignIn } from "./oauth.js";
import {
  checkedServerRow,
  importExternalMcpServers,
  listExternalMcpServers,
  discoverExternalMcpServer,
  deleteExternalMcpServer,
  revokeOAuth,
  updateExternalMcpAccess,
  updateExternalMcpEnabled,
} from "./external.js";

it.each(["legacy", "dcr", "registered", "cimd", "cimd-specific", "cimd-mismatch", "cimd-unsupported", "unsupported", "redirect"])(
  "isolates %s OAuth through discovery, refresh, revoke and deletion", async (mode) => {
    vi.stubEnv("DATABASE_URL", "file:" + createTimestampedTestArtifactPath("db", "mcp-oauth", ".sqlite"));
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", "a".repeat(40));
    let base = "";
    const grants: (string | null)[] = [];
    const calls: string[] = [];
    const clients: (string | null)[] = [];
    const secrets: (string | null)[] = [];
    const received: (string | undefined)[] = [];
    let leaked = false;
    let challenge = false;
    let registrations = 0;
    let redirects = 0;
    const cimd = mode.startsWith("cimd");
    const registered = mode === "registered" || mode === "redirect";
    const dcr = mode === "legacy" || mode === "dcr";
    const shared = mode !== "cimd-specific";
    const supportsCimd = cimd && mode !== "cimd-unsupported";
    let clientId = registered ? "desktop" : cimd ? "https://example.test/mira/client.json" : "fixture";
    const original = globalThis.fetch;
    if (cimd) vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (!String(input).startsWith("https://example.test/mira/")) return original(input, init);
      if (!shared) {
        expect(String(input)).toMatch(/^https:\/\/example\.test\/mira\/[\w-]+\/client\.json$/);
        clientId = String(input);
      }
      const suffix = shared ? "" : "/" + new URL(clientId).pathname.split("/")[2];
      expect(init?.redirect).toBe("error");
      expect(init?.headers).toBeUndefined();
      return Response.json({
        client_id: clientId, client_name: "Mira", token_endpoint_auth_method: "none",
        redirect_uris: ["http://127.0.0.1/" + (mode === "cimd-mismatch" ? "wrong" : "custom") + suffix],
      });
    });
    const srv = http.createServer(async (req, res) => {
      if (req.url !== "/mcp" && (req.headers["x-org-id"] || req.headers["x-read-only"])) leaked = true;
      if (req.url === "/redirected") redirects++;
      let body = "";
      for await (const chunk of req) body += chunk;
      const send = (obj: unknown) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(obj));
      };
      if (req.url === "/mcp" && req.headers.authorization === "Bearer test-only" && body) {
        received.push(req.headers["x-org-id"] as string | undefined);
        if (mode === "redirect") {
          res.writeHead(307, { Location: base.replace("127.0.0.1", "localhost") + "/redirected" });
          res.end();
          return;
        }
        const { id, method, params } = JSON.parse(body);
        calls.push(method);
        if (mode === "registered" && method === "initialize") {
          res.statusCode = 400;
          return send({ jsonrpc: "2.0", id, error: {
            code: -32022, message: "unsupported", data: { supportedVersions: ["2026-07-28"] },
          } });
        }
        if (method === "server/discover") return send({ jsonrpc: "2.0", id, result: {
          supportedVersions: ["2026-07-28"], capabilities: { tools: {} },
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "fixture", version: "1" } },
        } });
        if (method === "tools/call" && challenge) {
          res.writeHead(403, { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="write"' });
          res.end();
          return;
        }
        if (method === "tools/call") return send({ jsonrpc: "2.0", id, result: {
          content: [{ type: "text", text: "record #101, issues" }],
        } });
        if (!id && id !== 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        return send({
          jsonrpc: "2.0",
          id,
          result:
            method === "initialize"
              ? {
                  protocolVersion: params.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: "fixture", version: "1" },
                }
              : { tools: [{ name: "demo", description: "Fixture", inputSchema: { type: "object" } }] },
        });
      }
      if (req.url?.startsWith("/.well-known/oauth-protected-resource"))
        return send({ resource: base + "/mcp", authorization_servers: [base] });
      if (req.url === "/" + ".well-known/oauth-authorization-server")
        return send({
          issuer: base,
          authorization_endpoint: base + "/authorize",
          token_endpoint: base + "/token",
          ...(dcr || mode === "cimd-unsupported" ? { registration_endpoint: base + "/register" } : {}),
          client_id_metadata_document_supported: supportsCimd,
          authorization_response_iss_parameter_supported: supportsCimd && shared,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: registered ? ["client_secret_post"] : ["none"],
        });
      if (req.url === "/register") {
        registrations++;
        const reg = JSON.parse(body);
        res.statusCode = 201;
        return send({ ...reg, client_id: "fixture" });
      }
      if (req.url === "/token") {
        const data = new URLSearchParams(body);
        clients.push(data.get("client_id"));
        secrets.push(data.get("client_secret"));
        grants.push(data.get("grant_type"));
        return send({
          access_token: "test-only",
          token_type: "Bearer",
          expires_in: grants.length === 1 ? 0 : 3600,
          refresh_token: "test-only-refresh",
        });
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const address = srv.address();
    if (!address || typeof address === "string") throw new Error();
    base = "http://127.0.0.1:" + address.port;
    const oauth = registered
      ? { clientId, clientSecret: "client-test-secret", callbackUrl: "http://127.0.0.1/custom", scope: "read" }
      : { clientRegistration: "cimd", clientMetadataBaseUrl: "https://example.test/mira", callbackUrl: "http://127.0.0.1/custom" };
    const extra = mode === "dcr"
      ? { oauth: { clientRegistration: "dcr", clientName: "Fixture" }, headers: { "X-Org-ID": "private-header" } }
      : registered || cimd ? { oauth, headers: { "X-Org-ID": "private-header", "X-Read-Only": "1" } } : { auth: "oauth" };
    const config = {
      disclaimerAccepted: true,
      servers: [{ name: "Fixture", config: { url: base + "/mcp", ...extra } }],
    };
    const [id] = importExternalMcpServers(config, 11);
    try {
      expect(listExternalMcpServers(12)).toEqual([]);
      expect(() => checkedServerRow(id, 12)).toThrow();
      const start = () => startSignIn(checkedServerRow(id, 11));
      resetDatabaseClients();
      const stored = checkedServerRow(id, 11);
      if (registered) {
        expect(readOAuthOptions(stored)).toEqual(extra);
        expect(() => readOAuthOptions({ ...stored, id: "other" })).toThrow();
        expect(() => readOAuthOptions({ ...stored, endpoint_url: base + "/other" })).toThrow();
        expect(() => readOAuthOptions({ ...stored, config_json: JSON.stringify({ ...JSON.parse(stored.config_json), ownerId: 12 }) })).toThrow();
      }
      expect(JSON.stringify([stored, listExternalMcpServers(11)])).not.toMatch(/private-header|client-test-secret/);
      if (mode === "unsupported" || mode === "cimd-mismatch" || mode === "cimd-unsupported") {
        await expect(start()).rejects.toThrow(mode === "unsupported" ? /dynamic client registration/ : /CIMD/);
        expect(grants).toEqual([]);
        expect(registrations).toBe(0);
        return;
      }
      if (registered || cimd) {
        const initial = await start();
        expect(new URL(initial.authorizationUrl).searchParams.get("client_id")).toBe(clientId);
        cancelSignIn(id, initial.ticket);
        await expect(finishSignIn(id, initial.ticket)).rejects.toThrow();
      }
      const { authorizationUrl, ticket } = await start();
      const url = new URL(authorizationUrl);
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      const callback = new URL(url.searchParams.get("redirect_uri")!);
      expect(url.searchParams.get("client_id")).toBe(clientId);
      if (registered) expect(url.searchParams.get("scope")).toBe("read");
      if (registered || cimd) expect(callback.pathname).toBe(shared ? "/custom" : "/custom/" + new URL(clientId).pathname.split("/")[2]);
      if (cimd && shared) callback.searchParams.set("iss", base);
      callback.searchParams.set("state", url.searchParams.get("state")!);
      callback.searchParams.set("code", "fixture");
      await expect(finishSignIn(id, "wrong")).rejects.toThrow();
      await fetch(callback);
      await finishSignIn(id, ticket);
      resetDatabaseClients();
      expect(checkedServerRow(id, 11).secret_json).not.toContain("test-only");
      if (mode === "redirect") {
        await expect(discoverExternalMcpServer(id, 11)).rejects.toThrow();
        expect(received).toEqual(["private-header"]);
        expect(redirects).toBe(0);
        return;
      }
      const record = await discoverExternalMcpServer(id, 11);
      expect(clients).toEqual([clientId, clientId]);
      expect(secrets).toEqual(Array(2).fill(registered ? "client-test-secret" : null));
      expect(registrations).toBe(dcr ? 1 : 0);
      expect(received).toEqual(Array(calls.length).fill(mode === "legacy" ? undefined : "private-header"));
      expect(leaked).toBe(false);
      expect(record.discoveredTools).toHaveLength(1);
      expect(record.oauth).toBe("authorized");
      expect(grants).toEqual(["authorization_code", "refresh_token"]);
      expect(calls).toContain("tools/list");
      expect(calls).not.toContain("tools/call");
      await expect(discoverExternalMcpServer(id, 12)).rejects.toThrow();
      if (mode === "registered") {
        expect(record.protocolVersion).toBe("2026-07-28");
        updateExternalMcpAccess(id, { agentEnabled: true });
        updateExternalMcpEnabled(id, true);
        const toolId = record.discoveredTools[0]!.projectedCapabilityId;
        const input = { toolId, args: {}, userId: 11 };
        expect((await executeHarnessInvocation(input)).status).toBe("awaiting_approval");
        // Matching arguments do not transfer an old native approval to a connector.
        const staleApproval = await executeHarnessInvocation({
          ...input, approvedInvocations: [{ toolId: "github_issue", inputHash: createInvocationInputHash({}) }],
        });
        expect(staleApproval.status).toBe("awaiting_approval");
        expect(calls).not.toContain("tools/call");
        const result = await executeHarnessInvocation({
          ...input, approvedInvocations: [{ toolId, inputHash: createInvocationInputHash({}) }],
        });
        expect(result.status).toBe("completed");
        expect(JSON.stringify(result)).toContain("record #101, issues");
        expect(calls).toEqual(["initialize", "server/discover", "tools/list", "tools/call"]);
        expect(received.at(-1)).toBe("private-header");
        challenge = true;
        const denied = await executeHarnessInvocation({
          ...input, approvedInvocations: [{ toolId, inputHash: createInvocationInputHash({}) }],
        });
        expect(denied.error).toMatchObject({ code: "external_mcp_rejected", retryable: false });
        expect(calls.filter(method => method === "tools/call")).toHaveLength(2);
        expect(grants).toEqual(["authorization_code", "refresh_token"]);
        expect(registrations).toBe(0);
      }
      revokeOAuth(id, 11);
      const retiredTool = record.discoveredTools[0]!.projectedCapabilityId;
      expect(getToolImplementation(retiredTool)).toBeUndefined();
      await expect(executeHarnessInvocation({ toolId: retiredTool, args: {}, userId: 11 })).rejects.toThrow("Tool not found");
      expect(checkedServerRow(id, 11).secret_json).toBe("{}");
      await expect(discoverExternalMcpServer(id, 11)).rejects.toThrow();
      const pending = await start();
      expect(new URL(pending.authorizationUrl).searchParams.get("client_id")).toBe(clientId);
      deleteExternalMcpServer(id);
      await expect(finishSignIn(id, pending.ticket)).rejects.toThrow();
    } finally {
      if (listExternalMcpServers(11).some((row) => row.id === id)) deleteExternalMcpServer(id);
      srv.closeAllConnections();
      srv.close();
      resetDatabaseClients();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  },
);

it("rejects invalid OAuth imports atomically, even when bypassing the desktop parser", () => {
  vi.stubEnv("DATABASE_URL", "file:" + createTimestampedTestArtifactPath("db", "mcp-oauth-invalid", ".sqlite"));
  const valid = { name: "Existing", config: { url: "https://example.test/mcp", auth: "oauth" } };
  try {
    for (const invalid of [
      { oauth: null }, { oauth: { clientSecret: "missing-id" } },
      { oauth: { clientId: "demo", clientRegistration: "dcr" } },
      { oauth: { clientRegistration: "cimd" } },
      { oauth: { clientRegistration: "cimd", clientMetadataBaseUrl: "http://example.test" } },
      { oauth: { callbackUrl: "https://example.test/callback" } },
      { oauth: { callbackUrl: "http://user@127.0.0.1/callback" } },
      { oauth: { callbackUrl: "http://localhost/callback?token=x" } },
      { oauth: { callbackUrl: "http://127.0.0.1:9100/callback", callbackPort: 9101 } },
      { headers: { "aUTHORIZATION": "credential" } },
      { headers: { "Mcp-Session-Id": "session" } },
      { headers: { "X-Org": "a", "x-org": "b" } },
      { headers: { "X-Org": "x\r\nAuthorization: invalid" } },
    ]) {
      const bad = { name: "Invalid", config: { ...valid.config, ...invalid } };
      expect(() => importExternalMcpServers({ disclaimerAccepted: true, servers: [valid, bad] }, 11)).toThrow();
      expect(listExternalMcpServers(11)).toEqual([]);
    }
  } finally {
    resetDatabaseClients();
    vi.unstubAllEnvs();
  }
});
