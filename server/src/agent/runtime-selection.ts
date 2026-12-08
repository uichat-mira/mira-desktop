/** Host-owned execution selection. Until AGT-087, the existing implicit
 * default remains pi_loop. The explicit Durable candidate never falls back. */
export type AgentRuntimeName = "pi_loop" | "langgraph" | "durable";

export const resolveAgentRuntimeName = (
  env: NodeJS.ProcessEnv = process.env,
): AgentRuntimeName => {
  const selected=env.MIRA_AGENT_RUNTIME?.trim().toLowerCase();
  return selected==="durable"?"durable":selected==="langgraph"?"langgraph":"pi_loop";
};
