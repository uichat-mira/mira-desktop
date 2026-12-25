import { describe, expect, it } from "vitest";
import {
  formatCustomMcpConfig,
  parseCustomMcpConfig,
} from "./manualConfig";

const localJson = `{"mcpServers":{"docs":{"command":"npx","args":["-y","@example/docs"],"env":{"TOKEN":"abc"}}}}`;
const cloudJson = `{"mcpServers":{"search":{"url":"https://example.test/mcp","headers":{"Authorization":"Bearer token"}}}}`;

describe("custom MCP config parsing", () => {
  it("parses multiple local services with string args and env", () => {
    expect(parseCustomMcpConfig(localJson, "local")).toEqual({
      ok: true,
      servers: [{ name: "docs", config: { command: "npx", args: ["-y", "@example/docs"], env: { TOKEN: "abc" } } }],
    });
  });

  it("parses cloud services with HTTP URLs and string headers", () => {
    expect(parseCustomMcpConfig(cloudJson, "cloud")).toEqual({
      ok: true,
      servers: [{ name: "search", config: { url: "https://example.test/mcp", headers: { Authorization: "Bearer token" } } }],
    });
  });

  it("round-trips a Pi OAuth client with application headers, marking the import for explicit sign-in", () => {
    const config = {
      url: "https://example.test/mcp",
      oauth: { clientId: "desktop", callbackUrl: "http://127.0.0.1:8123/callback", scope: "read" },
      headers: { "X-MCP-Toolsets": "issues" },
    };
    const result = formatCustomMcpConfig(JSON.stringify({ mcpServers: { demo: config } }), "cloud");
    expect(result.ok && parseCustomMcpConfig(result.value, "cloud")).toEqual({
      ok: true, servers: [{ name: "demo", config: { ...config, auth: "oauth" } }],
    });
  });

  it.each(["Authorization", "aUThoRIZation", "Mcp-Protocol-Version", "MCP-Param-Id", "Cookie", "Host", "Content-Type", "X-Api-Key"])("blocks %s on OAuth imports", name => {
    const demo = { url: "https://example.test", auth: "oauth", headers: { [name]: "x" } };
    expect(parseCustomMcpConfig(JSON.stringify({ mcpServers: { demo } }), "cloud")).toEqual({ ok: false, error: "oauthHeadersInvalid" });
  });

  it("refuses to import URL or header placeholders before the user replaces them", () => {
    const sentry = { url: "https://mcp.sentry.dev/mcp/<ORG_SLUG>/<PROJECT_SLUG>", auth: "oauth" };
    expect(parseCustomMcpConfig(JSON.stringify({ mcpServers: { sentry } }), "cloud"))
      .toEqual({ ok: false, error: "cloudPlaceholderRequired" });
    const apifox = {
      url: "https://api.apifox.com/mcp",
      headers: { Authorization: "Bearer <APIFOX_ACCESS_TOKEN>", "X-Apifox-Api-Version": "2025-09-01" },
    };
    expect(parseCustomMcpConfig(JSON.stringify({ mcpServers: { apifox } }), "cloud"))
      .toEqual({ ok: false, error: "cloudPlaceholderRequired" });
    const filled = {
      url: "https://mcp.sentry.dev/mcp/acme/backend",
      auth: "oauth",
    };
    expect(parseCustomMcpConfig(JSON.stringify({ mcpServers: { sentry: filled } }), "cloud")).toEqual({
      ok: true,
      servers: [{ name: "sentry", config: filled }],
    });
  });

  it.each([
    ["invalid json", "{", "local", "invalidJson"],
    ["missing root", "{}", "local", "serversRequired"],
    ["empty server map", `{"mcpServers":{}}`, "local", "serversRequired"],
    ["empty local command", `{"mcpServers":{"docs":{"command":" "}}}`, "local", "localCommandRequired"],
    ["invalid args", `{"mcpServers":{"docs":{"command":"npx","args":[1]}}}`, "local", "localArgsInvalid"],
    ["invalid env", `{"mcpServers":{"docs":{"command":"npx","env":{"TOKEN":1}}}}`, "local", "localEnvInvalid"],
    ["invalid cloud scheme", `{"mcpServers":{"search":{"url":"file:///tmp/mcp"}}}`, "cloud", "cloudUrlInvalid"],
    ["invalid headers", `{"mcpServers":{"search":{"url":"https://example.test","headers":{"x":false}}}}`, "cloud", "cloudHeadersInvalid"],
    ["cloud without a URL", `{"mcpServers":{"search":{"url":""}}}`, "cloud", "cloudUrlRequired"],
    ["mixed transport fields", `{"mcpServers":{"search":{"command":"npx","url":"https://example.test"}}}`, "local", "mixedTransport"],
    ["local configuration in a cloud batch", `{"mcpServers":{"search":{"command":"npx"}}}`, "cloud", "modeMismatch"],
  ] as const)("rejects %s", (_label, raw, mode, error) => {
    expect(parseCustomMcpConfig(raw, mode)).toEqual({ ok: false, error });
  });

  it("formats only valid JSON and preserves invalid text through the caller result", () => {
    expect(formatCustomMcpConfig(localJson, "local")).toEqual({
      ok: true,
      value: JSON.stringify(JSON.parse(localJson), null, 2),
    });
    expect(formatCustomMcpConfig("{", "local")).toEqual({ ok: false, error: "invalidJson" });
  });
});
