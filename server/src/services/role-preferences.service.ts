import { z } from "zod";
import { getSqlite } from "@/db";
import { readRolePreferences, writeRolePreferences } from "@/db/repositories/role-preferences";
import { createAppError } from "@/utils/errors.js";

const phrase = (size: number) => z.string().trim().max(size).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u);
const address = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("none") }).strict(),
  z.object({ mode: z.literal("custom"), text: phrase(32).min(1) }).strict(),
]);

const changesSchema = z.object({
  address: address.nullish(),
  selfName: phrase(32).nullish(),
  tone: phrase(120).nullish(),
  feedbackStyle: phrase(120).nullish(),
}).strict();

export type PreferenceChanges = z.infer<typeof changesSchema>;
export type InteractionPreferences = {
  personaId: string;
  revision: number;
  address?: z.infer<typeof address>;
  selfName?: string;
  tone?: string;
  feedbackStyle?: string;
};

function get(id: string, userId: number): InteractionPreferences | null {
  const row = readRolePreferences(id, userId);
  if (!row) return null;
  const result: InteractionPreferences = { personaId: id, revision: row.revision };
  if (row.addressMode === "none") result.address = { mode: "none" };
  if (row.addressMode === "custom") result.address = { mode: "custom", text: row.addressText! };
  if (row.selfName) result.selfName = row.selfName;
  if (row.tone) result.tone = row.tone;
  if (row.feedbackStyle) result.feedbackStyle = row.feedbackStyle;
  return result;
}

function update(id: string, userId: number, expectedRevision: number, changes: PreferenceChanges) {
  const input = changesSchema.safeParse(changes);
  if (!input.success || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw createAppError({ statusCode: 400, code: "INVALID_ROLE_PREFERENCES", message: "Invalid preferences" });
  }
  return getSqlite().transaction(() => {
    const current = get(id, userId);
    if (!current) return null;
    if (current.revision !== expectedRevision) {
      throw createAppError({ statusCode: 409, code: "ROLE_PREFERENCES_CONFLICT", message: "Preferences changed" });
    }
    const next = { ...current, ...input.data };
    writeRolePreferences({
      roleId: id,
      revision: current.revision + 1,
      addressMode: next.address?.mode ?? null,
      addressText: next.address?.mode === "custom" ? next.address.text : null,
      selfName: next.selfName || null,
      tone: next.tone || null,
      feedbackStyle: next.feedbackStyle || null,
    });
    return get(id, userId);
  }).immediate();
}

export const rolePreferencesService = {
  get,
  update,
  reset(id: string, userId: number, expectedRevision: number) {
    // Retain a revision even when every field is cleared, invalidating old edits.
    return update(id, userId, expectedRevision, {
      address: null, selfName: null, tone: null, feedbackStyle: null,
    });
  },
};
