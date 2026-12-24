import { expect, it } from "vitest";
import { catalog, catalogUrl } from "./catalog";
import { parseCustomMcpConfig } from "./manualConfig";

it("ships unique, credential-free templates accepted by manual import", () => {
  expect(catalog.length).toBeGreaterThan(0);
  expect(new Set(catalog.map(item => item.url)).size).toBe(catalog.length);
  for (const entry of catalog) {
    expect(entry.logo).toBeTruthy();
    expect(entry.description.zh && entry.description.en).toBeTruthy();
    expect(new URL(entry.homepage).protocol).toBe("https:");
    expect(new URL(entry.url).protocol).toBe("https:");
    expect(Object.keys(entry.mcpServers)).toEqual([entry.name]);
    expect(entry.json).not.toMatch(/clientSecret|authorization"|api[-_]?key|bearer |access_token/i);
    const config = { ...entry.mcpServers[entry.name] };
    let json = entry.json;
    if (entry.auth === "queryKey") {
      expect(new URL(config.url).searchParams.get("key")).toBe("");
      expect(parseCustomMcpConfig(json, "cloud")).toEqual({ ok: false, error: "cloudKeyRequired" });
      config.url = config.url.replace("key=", "key=fixture");
      json = JSON.stringify({ mcpServers: { [entry.name]: config } });
      expect(catalogUrl(config.url)).toBe(entry.url);
    }
    expect(parseCustomMcpConfig(json, "cloud")).toMatchObject({
      ok: true, servers: [{ name: entry.name, config }],
    });
  }
});
