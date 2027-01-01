import { AGENT_EFFORT_LEVELS, type AgentEffort } from "@ui-chat-mira/core/agent-effort";
export const AGENT_EXECUTION_STRENGTHS=AGENT_EFFORT_LEVELS;
export type AgentExecutionStrength=AgentEffort;
export const DEFAULT_AGENT_EXECUTION_STRENGTH=null;
export const EFFORT_SQL_VALUES=AGENT_EFFORT_LEVELS.map(level=>"'"+level+"'").join(", ");
// Candidate default for native boundary validation; final calibration is a product decision.
export const DEFAULT_MAX_TURNS = 256;
export type NativeExecutionPolicy = Readonly<{version: 1; autoCompaction: boolean; maxTurns: number}>;
export const DEFAULT_NATIVE_EXECUTION: NativeExecutionPolicy = {version:1,autoCompaction:true,maxTurns:DEFAULT_MAX_TURNS};
export function isNativeExecutionPolicy(value: unknown): value is NativeExecutionPolicy {
  if (!value || typeof value !== "object") return false;
  const p=value as Partial<NativeExecutionPolicy>;
  return p.version===1&&typeof p.autoCompaction==="boolean"&&Number.isSafeInteger(p.maxTurns)&&p.maxTurns!>=1;
}
export function frozenNativeExecution(value: unknown): NativeExecutionPolicy {
  if (!isNativeExecutionPolicy(value)) throw Error("Original Agent Run has no supported native execution policy.");
  return {version:1,autoCompaction:value.autoCompaction,maxTurns:value.maxTurns};
}
