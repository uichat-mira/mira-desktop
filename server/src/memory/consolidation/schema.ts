import type { ConsolidationChange, ConsolidationSettings } from "@ui-chat-mira/core";
import { z } from "zod";
import { agentLanguageModelBindingInputSchema } from "@/language-models/config";
import { MemoryChangeError } from "../types";

const revision = z.string().regex(/^[a-f0-9]{64}$/);
const model = agentLanguageModelBindingInputSchema.shape.binding;
const frequency = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("idle") }).strict(),
  z.object({ mode: z.literal("after-turn") }).strict(),
  z.object({ mode: z.literal("interval"), minutes: z.number().int().positive().safe() }).strict(),
  z.object({ mode: z.literal("daily"), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }).strict(),
  z.object({ mode: z.literal("manual") }).strict(),
]) satisfies z.ZodType<ConsolidationSettings["frequency"]>;

const preview = z.object({ model }).strict();
const command = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false), revision }).strict(),
  z.object({
    enabled: z.literal(true), revision, model, frequency,
    consent: z.object({
      newDesktopMessages: z.literal(true),
      currentMemories: z.literal(true),
      generationRevision: revision,
      cloudEmbeddingRevision: revision.optional(),
    }).strict(),
  }).strict(),
]) satisfies z.ZodType<ConsolidationChange>;

export function parseConsolidationPreview(body: unknown) {
  const result = preview.safeParse(body);
  if (!result.success) throw new MemoryChangeError("invalid");
  return result.data.model;
}

export function parseConsolidationChange(body: unknown) {
  const result = command.safeParse(body);
  if (!result.success) throw new MemoryChangeError("invalid");
  return result.data;
}
