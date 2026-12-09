/** Formal Host admission has no engine selector. Reject obsolete overrides
 * before persistence. Ordinary chat never consults this setting. */
export function assertDurableHostRuntime(env: NodeJS.ProcessEnv = process.env): void {
  const value = env.MIRA_AGENT_RUNTIME;
  if (value !== undefined && value.trim().toLowerCase() !== "durable") {
    throw new Error("Invalid MIRA_AGENT_RUNTIME: only durable is supported; historical Agent engines are retired from Host admission.");
  }
}
