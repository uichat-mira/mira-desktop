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

/** Formal Host admission has no engine selector. Reject obsolete overrides
 * before persistence; the disconnected historical facade is removed in the
 * remaining AGT-088 slices. Ordinary chat never consults this setting. */
export function assertDurableHostRuntime(env: NodeJS.ProcessEnv = process.env): void {
  const value = env.MIRA_AGENT_RUNTIME;
  if (value !== undefined && value.trim().toLowerCase() !== "durable") {
    throw new Error("Invalid MIRA_AGENT_RUNTIME: only durable is supported; historical Agent engines are retired from Host admission.");
  }
}
