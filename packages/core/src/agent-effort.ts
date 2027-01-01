/** Pi native model effort names. No tier-to-budget mapping. */
export const AGENT_EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type AgentEffort = typeof AGENT_EFFORT_LEVELS[number];
export type ModelEffort = {levels: AgentEffort[]; defaultLevel: AgentEffort};
export const isAgentEffort=(value:unknown):value is AgentEffort=>AGENT_EFFORT_LEVELS.some(level=>level===value);

/** An unavailable preference is not a provider parameter. The view and runtime
 * use the same resolution: thread -> account -> actual model default. */
export function resolveModelEffort(model:ModelEffort,thread?:AgentEffort|null,account?:AgentEffort|null):AgentEffort {
  return [thread,account].find((level):level is AgentEffort=>!!level&&model.levels.includes(level))??model.defaultLevel;
}
