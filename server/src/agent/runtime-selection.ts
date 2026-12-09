/** Host-owned execution selection. AGT-087 selects Durable by default on every
 * Host. Historical engines require explicit selection until AGT-088 removes them. */
export type AgentRuntimeName = "pi_loop" | "langgraph" | "durable";

export const resolveAgentRuntimeName = (
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntimeName => {
  if (env.MIRA_AGENT_RUNTIME === undefined) return "durable";
  const selected = env.MIRA_AGENT_RUNTIME.trim().toLowerCase();
  if (selected === "durable" || selected === "langgraph" || selected === "pi_loop") return selected;
  throw new Error("Invalid MIRA_AGENT_RUNTIME: expected pi_loop, langgraph or durable.");
};
