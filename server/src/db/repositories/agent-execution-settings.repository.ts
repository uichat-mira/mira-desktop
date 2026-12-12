import { isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { threadRepository } from "./thread.repository";
import { getSqlite } from "../index";
import { AGENT_EXECUTION_STRENGTHS, DEFAULT_AGENT_EXECUTION_STRENGTH, type AgentExecutionStrength } from "@/agent/request-budget/host-policy";

function ensureTable() {
  const db = getSqlite();
  db.exec(`CREATE TABLE IF NOT EXISTS agent_execution_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    strength TEXT NOT NULL CHECK (strength IN ('low', 'medium', 'high')),
    approval_threshold TEXT NOT NULL DEFAULT 'off' CHECK (approval_threshold IN ('off', 'low', 'medium', 'high'))
  )`);
  if (!(db.prepare("PRAGMA table_info(agent_execution_settings)").all() as {name:string}[]).some(column => column.name === "approval_threshold")) {
    db.exec("ALTER TABLE agent_execution_settings ADD COLUMN approval_threshold TEXT NOT NULL DEFAULT 'off' CHECK (approval_threshold IN ('off', 'low', 'medium', 'high'))");
  }
  return db;
}

export const agentExecutionSettingsRepository = {
  get(userId: number): AgentExecutionStrength {
    const row = ensureTable().prepare("SELECT strength FROM agent_execution_settings WHERE user_id = ?").get(userId) as { strength: AgentExecutionStrength } | undefined;
    return row?.strength ?? DEFAULT_AGENT_EXECUTION_STRENGTH;
  },
  getApproval(userId: number): ToolApprovalThreshold {
    const row = ensureTable().prepare("SELECT approval_threshold FROM agent_execution_settings WHERE user_id = ?").get(userId) as {approval_threshold: unknown} | undefined;
    return isToolApprovalThreshold(row?.approval_threshold) ? row.approval_threshold : "off";
  },
  setApproval(userId: number, threshold: ToolApprovalThreshold): ToolApprovalThreshold {
    if (!isToolApprovalThreshold(threshold)) throw Error("Invalid tool approval threshold.");
    ensureTable().prepare("INSERT INTO agent_execution_settings(user_id, strength, approval_threshold) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET approval_threshold = excluded.approval_threshold").run(userId, DEFAULT_AGENT_EXECUTION_STRENGTH, threshold);
    return threshold;
  },
  resolveApproval(userId: number, threadId: string): ToolApprovalThreshold {
    const thread = threadRepository.findById(threadId, userId);
    if (!thread || thread.status !== "active") return "off";
    return thread.toolApprovalThreshold ?? this.getApproval(userId);
  },
  set(userId: number, strength: AgentExecutionStrength) {
    if (!AGENT_EXECUTION_STRENGTHS.includes(strength)) throw Error("Invalid Agent execution strength.");
    ensureTable().prepare("INSERT INTO agent_execution_settings(user_id, strength) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET strength = excluded.strength").run(userId, strength);
    return strength;
  },
};
