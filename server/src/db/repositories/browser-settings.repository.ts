import { getSqlite } from "@/db";

export type BrowserProxy =
  | { mode: "system" | "direct" }
  | { mode: "http" | "socks5"; host: string; port: number };

export function isBrowserProxy(value: unknown): value is BrowserProxy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proxy = value as Record<string, unknown>;
  if (proxy.mode === "system" || proxy.mode === "direct") return Object.keys(proxy).length === 1;
  return (proxy.mode === "http" || proxy.mode === "socks5") &&
    Object.keys(proxy).length === 3 &&
    typeof proxy.host === "string" && proxy.host.length <= 253 &&
    /^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(proxy.host) &&
    typeof proxy.port === "number" && Number.isInteger(proxy.port) && proxy.port >= 1 && proxy.port <= 65535;
}

function settingsDb() {
  const db = getSqlite();
  db.exec("CREATE TABLE IF NOT EXISTS browser_profile_settings (profile_id TEXT PRIMARY KEY REFERENCES browser_profile_identities(profile_id) ON DELETE CASCADE, proxy_json TEXT NOT NULL)");
  return db;
}

export const browserSettingsRepository = {
  get(profileId: string): BrowserProxy {
    const row = settingsDb().prepare("SELECT proxy_json FROM browser_profile_settings WHERE profile_id = ?").get(profileId) as { proxy_json: string } | undefined;
    if (!row) return { mode: "system" };
    const proxy: unknown = JSON.parse(row.proxy_json);
    if (!isBrowserProxy(proxy)) throw new Error("Invalid persisted browser proxy");
    return proxy;
  },
  update(profileId: string, proxy: BrowserProxy): BrowserProxy {
    if (!isBrowserProxy(proxy)) throw new Error("Invalid browser proxy");
    settingsDb().prepare("INSERT INTO browser_profile_settings (profile_id, proxy_json) VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET proxy_json=excluded.proxy_json").run(profileId, JSON.stringify(proxy));
    return this.get(profileId);
  },
};
