import { expect, it } from "vitest";
import { catalog, catalogEntryMatchesUrl, catalogUrl } from "./catalog";
import { parseCustomMcpConfig } from "./manualConfig";

const placeholder = /<[A-Z][A-Z0-9_]+>/;
const fillPlaceholders = (raw: string) =>
  raw.replace(/<[A-Z][A-Z0-9_]+>/g, token => "fixture-" + token.slice(1, -1).toLowerCase());

it("ships unique, credential-free templates accepted by manual import", () => {
  expect(catalog.length).toBeGreaterThanOrEqual(20);
  expect(new Set(catalog.map(item => item.url)).size).toBe(catalog.length);
  for (const entry of catalog) {
    expect(entry.logo).toBeTruthy();
    expect(entry.description.zh && entry.description.en).toBeTruthy();
    expect(new URL(entry.homepage).protocol).toBe("https:");
    expect(new URL(entry.url).protocol).toBe("https:");
    expect(Object.keys(entry.mcpServers)).toEqual([entry.name]);
    expect(entry.json).not.toMatch(/clientSecret|access_token"|Bearer [A-Za-z0-9._-]{8,}/);
    let config = { ...entry.mcpServers[entry.name] };
    for (const [name, value] of Object.entries(config.headers ?? {})) {
      if (name.toLowerCase() === "authorization") expect(value).toMatch(/^Bearer <[A-Z][A-Z0-9_]+>$/);
    }
    let json = entry.json;
    if (entry.auth === "queryKey") {
      expect(new URL(config.url).searchParams.get("key")).toBe("");
      expect(parseCustomMcpConfig(json, "cloud")).toEqual({ ok: false, error: "cloudKeyRequired" });
      config.url = config.url.replace("key=", "key=fixture");
      json = JSON.stringify({ mcpServers: { [entry.name]: config } });
    }
    if (placeholder.test(entry.json)) {
      expect(parseCustomMcpConfig(json, "cloud")).toEqual({ ok: false, error: "cloudPlaceholderRequired" });
      json = fillPlaceholders(json);
      config = JSON.parse(json).mcpServers[entry.name];
    }
    expect(catalogEntryMatchesUrl(entry.url, config.url)).toBe(true);
    expect(parseCustomMcpConfig(json, "cloud")).toMatchObject({
      ok: true, servers: [{ name: entry.name, config }],
    });
  }
});

it("matches installed URLs against templates with placeholders", () => {
  expect(catalogEntryMatchesUrl(
    "https://mcp.sentry.dev/mcp/<ORG_SLUG>/<PROJECT_SLUG>",
    "https://mcp.sentry.dev/mcp/acme/backend",
  )).toBe(true);
  expect(catalogEntryMatchesUrl(
    "https://mcp.sentry.dev/mcp/<ORG_SLUG>/<PROJECT_SLUG>",
    "https://mcp.sentry.dev/mcp/acme",
  )).toBe(false);
  expect(catalogEntryMatchesUrl(
    "https://mcp.supabase.com/mcp?project_ref=<PROJECT_REF>&read_only=true&features=database,docs",
    "https://mcp.supabase.com/mcp?project_ref=abc123&read_only=true&features=database,docs",
  )).toBe(true);
  expect(catalogEntryMatchesUrl(
    "https://mcp.supabase.com/mcp?project_ref=<PROJECT_REF>&read_only=true&features=database,docs",
    "https://mcp.supabase.com/mcp?read_only=true&features=database,docs",
  )).toBe(false);
  expect(catalog.find(entry => entry.name === "Apifox")?.auth).toBe("token");
  expect(catalogUrl("https://mcp.supabase.com/mcp?project_ref=<PROJECT_REF>")).toContain("<PROJECT_REF>");
});
