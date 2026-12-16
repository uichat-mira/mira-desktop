export const languageModelProtocols = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
export type LanguageModelProtocol = typeof languageModelProtocols[number];
export type LanguageModelEntry = { id: string; name: string };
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
