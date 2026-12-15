import { isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import { threadRepository } from "./thread.repository";
import { getSqlite } from "../index";
import { AGENT_EXECUTION_STRENGTHS, DEFAULT_AGENT_EXECUTION_STRENGTH, type AgentExecutionStrength, DEFAULT_NATIVE_EXECUTION, DEFAULT_MAX_TURNS, frozenNativeExecution, type NativeExecutionPolicy, EFFORT_SQL_VALUES } from "@/agent/execution-settings";

function ensureTable() {
  const db = getSqlite();
  db.exec(`CREATE TABLE IF NOT EXISTS agent_execution_settings (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    strength TEXT CHECK (strength IN (${EFFORT_SQL_VALUES})),
    approval_threshold TEXT NOT NULL DEFAULT 'off' CHECK (approval_threshold IN ('off', 'low', 'medium', 'high')),
    auto_compaction INTEGER NOT NULL DEFAULT 1 CHECK (auto_compaction IN (0,1)),
    max_turns INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_TURNS} CHECK (max_turns >= 1)
  )`);
  if (!(db.prepare("PRAGMA table_info(agent_execution_settings)").all() as {name:string}[]).some(column => column.name === "approval_threshold")) {
    db.exec("ALTER TABLE agent_execution_settings ADD COLUMN approval_threshold TEXT NOT NULL DEFAULT 'off' CHECK (approval_threshold IN ('off', 'low', 'medium', 'high'))");
  }
  const columns=(db.prepare("PRAGMA table_info(agent_execution_settings)").all() as {name:string}[]).map(c=>c.name);
  if(!columns.includes("auto_compaction"))db.exec("ALTER TABLE agent_execution_settings ADD COLUMN auto_compaction INTEGER NOT NULL DEFAULT 1 CHECK (auto_compaction IN (0,1))");
  if(!columns.includes("max_turns"))db.exec(`ALTER TABLE agent_execution_settings ADD COLUMN max_turns INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_TURNS} CHECK (max_turns >= 1)`);
  const definition=(db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_execution_settings'").get() as {sql:string}).sql;
  if(!definition.includes("'xhigh'"))db.transaction(()=>{
    db.exec("ALTER TABLE agent_execution_settings RENAME COLUMN strength TO retired_strength");
    db.exec(`ALTER TABLE agent_execution_settings ADD COLUMN strength TEXT CHECK (strength IN (${EFFORT_SQL_VALUES}))`);
    db.exec("UPDATE agent_execution_settings SET strength=retired_strength");
    db.exec("ALTER TABLE agent_execution_settings DROP COLUMN retired_strength");
  })();
  return db;
}

export const agentExecutionSettingsRepository = {
  get(userId: number): AgentExecutionStrength | null {
    const row = ensureTable().prepare("SELECT strength FROM agent_execution_settings WHERE user_id = ?").get(userId) as { strength: AgentExecutionStrength | null } | undefined;
    return row?.strength ?? DEFAULT_AGENT_EXECUTION_STRENGTH;
  },
  getNativeExecution(userId:number):NativeExecutionPolicy {
    const row=ensureTable().prepare("SELECT auto_compaction,max_turns FROM agent_execution_settings WHERE user_id=?").get(userId) as {auto_compaction:number;max_turns:number}|undefined;
    return row?frozenNativeExecution({version:1,autoCompaction:row.auto_compaction===1,maxTurns:row.max_turns}):{...DEFAULT_NATIVE_EXECUTION};
  },
  getSettings(userId:number) {
    const {autoCompaction,maxTurns}=this.getNativeExecution(userId);
    return {strength:this.get(userId),autoCompaction,maxTurns};
  },
  setSettings(userId:number,patch:Partial<{strength:AgentExecutionStrength|null;autoCompaction:boolean;maxTurns:number}>) {
    return ensureTable().transaction(()=>{
      const next={...this.getSettings(userId),...patch};
      if(next.strength!==null&&!AGENT_EXECUTION_STRENGTHS.includes(next.strength))throw Error("Invalid Agent effort.");
      frozenNativeExecution({version:1,autoCompaction:next.autoCompaction,maxTurns:next.maxTurns});
      ensureTable().prepare("INSERT INTO agent_execution_settings(user_id,strength,auto_compaction,max_turns) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET strength=excluded.strength,auto_compaction=excluded.auto_compaction,max_turns=excluded.max_turns").run(userId,next.strength,next.autoCompaction?1:0,next.maxTurns);
      return next;
    })();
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
  set(userId: number, strength: AgentExecutionStrength|null) {
    if (strength!==null&&!AGENT_EXECUTION_STRENGTHS.includes(strength)) throw Error("Invalid Agent execution strength.");
    ensureTable().prepare("INSERT INTO agent_execution_settings(user_id, strength) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET strength = excluded.strength").run(userId, strength);
    return strength;
  },
};
