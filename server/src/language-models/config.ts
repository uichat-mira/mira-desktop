import { z } from "zod";

import { languageModelProtocols, agentLanguageModelRoles, type LanguageModelProviderInput, type LanguageModelProvider } from "@ui-chat-mira/core/language-models";
const nonempty = z.string().trim().min(1);
const baseUrl = nonempty.max(4096).refine(value => {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
});
const tokens = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional();
const limits = { contextWindow: tokens, maxTokens: tokens };
const modelSchema = z.object({
  id: nonempty.max(512), name: nonempty.max(512), ...limits,
  discovered: z.object(limits).strict().optional(),
}).strict().refine(m => !m.contextWindow || !m.maxTokens || m.maxTokens < m.contextWindow);
export const providerInputSchema = z.object({
  name: nonempty.max(256),
  endpoint: baseUrl,
  protocol: z.enum(languageModelProtocols),
  apiKey: z.string().trim().max(8192).optional(),
  models: z.array(modelSchema).max(1000).refine(models => new Set(models.map(model => model.id)).size === models.length),
}).strict();
export type ProviderInput = LanguageModelProviderInput;
export type PublicProvider = LanguageModelProvider;

export const agentLanguageModelRoleSchema = z.enum(agentLanguageModelRoles);
export const agentLanguageModelBindingInputSchema = z.object({
  binding: z.object({ providerId: z.string().uuid(), modelId: nonempty.max(512) }).strict().nullable(),
}).strict();
