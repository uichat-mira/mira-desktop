import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol.js";

// Old persisted runs can carry private flow state. Keep rejecting these
// before model dispatch until those request contexts have been retired.
const DIRECTIVE_PREFIX = "MIRA_SKILL_DIRECTIVE_V1:";

export const hasRetiredSkillDirective = (
  messages: NormalizedChatMessage[] | undefined,
): boolean => {
  const message = [...(messages ?? [])]
    .reverse()
    .find((item) => item.role === "system" && item.content.startsWith(DIRECTIVE_PREFIX));
  if (!message) return false;
  try {
    const parsed = JSON.parse(message.content.slice(DIRECTIVE_PREFIX.length)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const value = parsed as Record<string, unknown>;
    return typeof value.skillId === "string" && typeof value.phase === "string";
  } catch {
    return false;
  }
};
