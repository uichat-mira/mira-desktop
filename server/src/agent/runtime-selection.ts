/** Host-owned execution selection. Until AGT-087, the existing implicit
 * default remains pi_loop. The explicit Durable candidate never falls back. */
export type AgentRuntimeName = "pi_loop" | "langgraph" | "durable";

export const resolveAgentRuntimeName = (
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntimeName => {
  if (env.MIRA_AGENT_RUNTIME === undefined) return "pi_loop";
  const selected = env.MIRA_AGENT_RUNTIME.trim().toLowerCase();
  if (selected === "durable" || selected === "langgraph" || selected === "pi_loop") return selected;
  throw new Error("Invalid MIRA_AGENT_RUNTIME: expected pi_loop, langgraph or durable.");
};
