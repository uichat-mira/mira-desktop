import { getSqlite } from "@/db";

export type AgentBudgetSettings = { maxRequests: number; maxWallSeconds: number };
export const DEFAULT_AGENT_BUDGET: Readonly<AgentBudgetSettings> = { maxRequests: 32, maxWallSeconds: 300 };
export const AGENT_BUDGET_LIMITS = { maxRequests: 256, maxWallSeconds: 300 } as const;

export function isAgentBudgetSettings(value: unknown): value is AgentBudgetSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as AgentBudgetSettings;
  return Object.keys(v).length === 2 &&
    Number.isSafeInteger(v.maxRequests) && v.maxRequests >= 1 && v.maxRequests <= AGENT_BUDGET_LIMITS.maxRequests &&
    Number.isSafeInteger(v.maxWallSeconds) && v.maxWallSeconds >= 1 && v.maxWallSeconds <= AGENT_BUDGET_LIMITS.maxWallSeconds;
}

function settingsDb() {
  const db = getSqlite();
  db.exec(`CREATE TABLE IF NOT EXISTS agent_budget_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    max_requests INTEGER NOT NULL CHECK(max_requests BETWEEN 1 AND ${AGENT_BUDGET_LIMITS.maxRequests}),
    max_wall_seconds INTEGER NOT NULL CHECK(max_wall_seconds BETWEEN 1 AND ${AGENT_BUDGET_LIMITS.maxWallSeconds})
  )`);
  return db;
}

export const agentBudgetRepository = {
  get(userId: number): AgentBudgetSettings {
    const row = settingsDb().prepare("SELECT max_requests AS maxRequests, max_wall_seconds AS maxWallSeconds FROM agent_budget_settings WHERE user_id=?").get(userId);
    if (row === undefined) return { ...DEFAULT_AGENT_BUDGET };
    if (!isAgentBudgetSettings(row)) throw new Error("Invalid persisted Agent budget.");
    return row;
  },
  update(userId: number, settings: AgentBudgetSettings): AgentBudgetSettings {
    if (!isAgentBudgetSettings(settings)) throw new Error("Invalid Agent budget.");
    settingsDb().prepare("INSERT INTO agent_budget_settings (user_id, max_requests, max_wall_seconds) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET max_requests=excluded.max_requests, max_wall_seconds=excluded.max_wall_seconds").run(userId, settings.maxRequests, settings.maxWallSeconds);
    return this.get(userId);
  },
};
