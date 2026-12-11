import { getSqlite } from "../index";
import { AGENT_EXECUTION_STRENGTHS, DEFAULT_AGENT_EXECUTION_STRENGTH, type AgentExecutionStrength } from "@/agent/request-budget/host-policy";

function ensureTable() {
  const db = getSqlite();
  db.exec(`CREATE TABLE IF NOT EXISTS agent_execution_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    strength TEXT NOT NULL CHECK (strength IN ('low', 'medium', 'high'))
  )`);
  return db;
}

export const agentExecutionSettingsRepository = {
  get(userId: number): AgentExecutionStrength {
    const row = ensureTable().prepare("SELECT strength FROM agent_execution_settings WHERE user_id = ?").get(userId) as { strength: AgentExecutionStrength } | undefined;
    return row?.strength ?? DEFAULT_AGENT_EXECUTION_STRENGTH;
  },
  set(userId: number, strength: AgentExecutionStrength) {
    if (!AGENT_EXECUTION_STRENGTHS.includes(strength)) throw Error("Invalid Agent execution strength.");
    ensureTable().prepare("INSERT INTO agent_execution_settings(user_id, strength) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET strength = excluded.strength").run(userId, strength);
    return strength;
  },
};
