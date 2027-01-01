import { AGENT_EFFORT_LEVELS } from "@ui-chat-mira/core/agent-effort";
import { findTemplate } from "./model-metadata.js";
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
const capabilities = {
  contextWindow: tokens, maxTokens: tokens, reasoning: z.boolean().optional(),
  input: z.union([z.tuple([z.literal("text")]), z.tuple([z.literal("text"), z.literal("image")])]).optional(),
};
const modelSchema = z.object({
  id: nonempty.max(512), name: nonempty.max(512), ...capabilities, piTemplate: nonempty.max(1024).optional(),
  thinkingLevelMap: z.record(z.enum(AGENT_EFFORT_LEVELS), nonempty.max(64).nullable()).optional(),
  discovered: z.object(capabilities).strict().optional(),
}).strict().refine(m => !m.contextWindow || !m.maxTokens || m.maxTokens < m.contextWindow);
export const resolutionSchema = z.object({
  endpoint: baseUrl,
  protocol: z.enum(languageModelProtocols),
  models: z.array(modelSchema).max(1000).refine(models => new Set(models.map(model => model.id)).size === models.length),
}).strict();
export const providerInputSchema = resolutionSchema.extend({
  name: nonempty.max(256),
  apiKey: z.string().trim().max(8192).optional(),
}).refine(p => p.models.every(m => {
  if (m.piTemplate && !findTemplate(m.piTemplate, p.protocol)) return false;
  const map = m.thinkingLevelMap;
  if (!map) return true;
  const enabled = Object.entries(map).filter(([,value]) => value !== null);
  return m.reasoning === true && (map.off === undefined || map.off === null) &&
    AGENT_EFFORT_LEVELS.every(level => level === "off" || map[level] !== undefined) &&
    enabled.some(([level]) => level !== "off") &&
    new Set(enabled.map(([,value]) => value)).size === enabled.length &&
    (p.protocol !== "openai-responses" || enabled.every(([level,value]) => level === value && level !== "max"));
}));
export type ProviderInput = LanguageModelProviderInput;
export type PublicProvider = LanguageModelProvider;

export const agentLanguageModelRoleSchema = z.enum(agentLanguageModelRoles);
export const agentLanguageModelBindingInputSchema = z.object({
  binding: z.object({ providerId: z.string().uuid(), modelId: nonempty.max(512) }).strict().nullable(),
}).strict();
