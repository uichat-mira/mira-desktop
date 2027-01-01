import { getSqlite } from "@/db";

export type BrowserApprovalMode = "auto" | "confirm" | "observe";
export const isBrowserApprovalMode = (value: unknown): value is BrowserApprovalMode =>
  value === "auto" || value === "confirm" || value === "observe";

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
  db.exec("CREATE TABLE IF NOT EXISTS browser_profile_settings (profile_id TEXT PRIMARY KEY REFERENCES browser_profile_identities(profile_id) ON DELETE CASCADE, proxy_json TEXT NOT NULL, approval_mode TEXT NOT NULL DEFAULT 'auto')");
  const columns = db.prepare("PRAGMA table_info(browser_profile_settings)").all() as {name:string}[];
  if (!columns.some(column=>column.name==="approval_mode")) {
    db.exec("ALTER TABLE browser_profile_settings ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'auto'");
  }
  return db;
}

export const browserSettingsRepository = {
  getApprovalMode(profileId: string): BrowserApprovalMode {
    const row = settingsDb().prepare("SELECT approval_mode FROM browser_profile_settings WHERE profile_id=?").get(profileId) as {approval_mode:unknown} | undefined;
    if (!row) return "auto";
    if (!isBrowserApprovalMode(row.approval_mode)) throw new Error("Invalid persisted browser approval mode");
    return row.approval_mode;
  },
  getApprovalModeForUser(userId: number): BrowserApprovalMode {
    const row = settingsDb().prepare("SELECT profile_id FROM browser_profile_identities WHERE user_id=?").get(userId) as {profile_id:string} | undefined;
    return row ? this.getApprovalMode(row.profile_id) : "auto";
  },
  updateApprovalMode(profileId: string, mode: BrowserApprovalMode): BrowserApprovalMode {
    if (!isBrowserApprovalMode(mode)) throw new Error("Invalid browser approval mode");
    settingsDb().prepare("INSERT INTO browser_profile_settings (profile_id,proxy_json,approval_mode) VALUES (?, ?, ?) ON CONFLICT(profile_id) DO UPDATE SET approval_mode=excluded.approval_mode").run(profileId,JSON.stringify({mode:"system"}),mode);
    return this.getApprovalMode(profileId);
  },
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
