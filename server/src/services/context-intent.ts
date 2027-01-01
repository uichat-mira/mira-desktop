import { resolveContextPreferences, type ContextPreferenceLayers } from "@ui-chat-mira/core/context-preferences";
import { roleService } from "@/services/role.service";

export const resolveThreadRoleLlmParams = (
  roleId: string | null,
  userId: number,
): Record<string, unknown> | undefined => {
  if (!roleId) return undefined;
  const role = roleService.getRoleById(roleId, userId);
  if (!role) {
    return undefined;
  }

  const profile = role.llmProfile;
  const params = Object.fromEntries(
    Object.entries({
      temperature: profile.temperature,
      topP: profile.topP,
      topK: profile.topK,
      maxTokens: profile.maxTokens,
      frequencyPenalty: profile.frequencyPenalty,
      presencePenalty: profile.presencePenalty,
    }).filter(([, value]) => typeof value === "number"),
  );

  return Object.keys(params).length > 0 ? params : undefined;
};

// Merge only at admission. A more specific output setting can tighten,
// never raise, an inherited ceiling. The provider applies model capability.
export function applyReplyLimit(layers: ContextPreferenceLayers, params?: Record<string, unknown>) {
  const { replyMaxTokens } = resolveContextPreferences(layers, 0, true);
  if (!replyMaxTokens) return params;
  const requested = params?.maxTokens;
  if (requested !== undefined && (typeof requested !== "number" || !Number.isSafeInteger(requested) || requested <= 0))
    throw Error("Requested maximum output must be a positive safe integer.");
  return { ...params, maxTokens: Math.min(requested ?? replyMaxTokens, replyMaxTokens) };
}
