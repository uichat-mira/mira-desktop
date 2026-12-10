import { getSqlite } from "@/db";

export type AgentBudgetSettings = { maxRequests: number };
export const DEFAULT_AGENT_BUDGET: Readonly<AgentBudgetSettings> = { maxRequests: 128 };
export const AGENT_BUDGET_LIMITS = { maxRequests: 256 } as const;

export function isAgentBudgetSettings(value: unknown): value is AgentBudgetSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as AgentBudgetSettings;
  return Object.keys(v).length === 1 &&
    Number.isSafeInteger(v.maxRequests) && v.maxRequests >= 1 && v.maxRequests <= AGENT_BUDGET_LIMITS.maxRequests;
}

const createTable = `CREATE TABLE IF NOT EXISTS agent_budget_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    max_requests INTEGER NOT NULL CHECK(max_requests BETWEEN 1 AND ${AGENT_BUDGET_LIMITS.maxRequests})
  )`;

function settingsDb() {
  const db = getSqlite();
  db.exec(createTable);
  // G09: both historical time-budget schemas used this column. Remove only
  // the retired setting, preserving every account's request ceiling.
  const legacy = () => (db.prepare("PRAGMA table_info(agent_budget_settings)").all() as {name:string}[])
    .some(column=>column.name==="max_wall_seconds");
  if (legacy()) db.transaction(() => {
    if (!legacy()) return;
    db.exec("ALTER TABLE agent_budget_settings RENAME TO agent_budget_settings_legacy_time");
    db.exec(createTable);
    db.exec("INSERT INTO agent_budget_settings (user_id,max_requests) SELECT user_id,max_requests FROM agent_budget_settings_legacy_time");
    db.exec("DROP TABLE agent_budget_settings_legacy_time");
  }).immediate();
  return db;
}

export const agentBudgetRepository = {
  get(userId: number): AgentBudgetSettings {
    const row = settingsDb().prepare("SELECT max_requests AS maxRequests FROM agent_budget_settings WHERE user_id=?").get(userId);
    if (row === undefined) return { ...DEFAULT_AGENT_BUDGET };
    if (!isAgentBudgetSettings(row)) throw new Error("Invalid persisted Agent budget.");
    return row;
  },
  update(userId: number, settings: AgentBudgetSettings): AgentBudgetSettings {
    if (!isAgentBudgetSettings(settings)) throw new Error("Invalid Agent budget.");
    settingsDb().prepare("INSERT INTO agent_budget_settings (user_id, max_requests) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET max_requests=excluded.max_requests").run(userId, settings.maxRequests);
    return this.get(userId);
  },
};
