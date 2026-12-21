export const languageModelProtocols = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
export type LanguageModelProtocol = typeof languageModelProtocols[number];
export type LanguageModelCapabilities = {
  input?: ["text"] | ["text", "image"];
  reasoning?: boolean;
};
export type LanguageModelEntry = LanguageModelCapabilities & {
  piTemplate?: string;
  id: string; name: string;
  contextWindow?: number;
  maxTokens?: number;
  discovered?: LanguageModelCapabilities & { contextWindow?: number; maxTokens?: number };
};
export type LanguageModelProviderInput = {
  name: string;
  endpoint: string;
  protocol: LanguageModelProtocol;
  apiKey?: string;
  models: LanguageModelEntry[];
};
export type LanguageModelProvider = Omit<LanguageModelProviderInput, "apiKey"> & { id: string; hasApiKey: boolean };

export type LanguageModelTestResult = { text: string; stopReason: string; usage: { input: number; output: number; totalTokens: number } };

export const agentLanguageModelRoles = ["main", "utility"] as const;
export type AgentLanguageModelRole = typeof agentLanguageModelRoles[number];
export type AgentLanguageModelBinding = { providerId: string; modelId: string };
export type AgentLanguageModelBindings = Record<AgentLanguageModelRole, AgentLanguageModelBinding | null>;

// A settings preset, not a fourth wire protocol. Existing canonical URLs work as-is.
const workersAiRoot = "https://api.cloudflare.com/client/v4/accounts/";
export const workersAiEndpoint = (accountId: string) => workersAiRoot + accountId + "/ai/v1";
export function workersAiAccount({ protocol, endpoint }: Pick<LanguageModelProviderInput, "protocol" | "endpoint">): string | null {
  if (protocol !== "openai-completions" || !endpoint.startsWith(workersAiRoot)) return null;
  const id = endpoint.slice(workersAiRoot.length, workersAiRoot.length + 32);
  if (!/^[a-f0-9]{32}$/i.test(id)) return null;
  const canonical = workersAiEndpoint(id);
  return endpoint === canonical || endpoint === canonical + "/" ? id : null;
}
