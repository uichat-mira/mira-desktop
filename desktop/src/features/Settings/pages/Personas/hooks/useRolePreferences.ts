import { useEffect, useState } from "react";
import {
  getRolePreferences, resetRolePreferences, updateRolePreferences,
  type InteractionPreferences, type PreferenceChanges,
} from "@/shared/api/rolePreferences";

export const limits = { nickname: 32, selfName: 32, tone: 120, feedbackStyle: 120 };
export type Mode = "inherit" | "custom" | "none";

function fields(prefs: InteractionPreferences) {
  return {
    mode: prefs.address?.mode ?? "inherit" as Mode,
    nickname: prefs.address?.mode === "custom" ? prefs.address.text : "",
    selfName: prefs.selfName ?? "",
    tone: prefs.tone ?? "",
    feedbackStyle: prefs.feedbackStyle ?? "",
  };
}

type Draft = ReturnType<typeof fields>;

function difference(prefs: InteractionPreferences, draft: Draft): PreferenceChanges {
  const saved = fields(prefs);
  const changes: PreferenceChanges = {};
  const nickname = draft.nickname.trim();
  const mode = draft.mode === "custom" && !nickname ? "inherit" : draft.mode;
  if (mode !== saved.mode || (mode === "custom" && nickname !== saved.nickname)) {
    changes.address = mode === "custom" ? { mode, text: nickname } : mode === "none" ? { mode } : null;
  }
  for (const key of ["selfName", "tone", "feedbackStyle"] as const) {
    if (saved[key] !== draft[key].trim()) changes[key] = draft[key].trim() || null;
  }
  return changes;
}

type Status = "loading" | "loadFailed" | "idle" | "saving" | "failed" | "conflict" | "saved" | "restored";

export function useRolePreferences(id: string) {
  const [prefs, setPrefs] = useState<InteractionPreferences>();
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setPrefs(undefined);
    setDraft(undefined);
    getRolePreferences(id).then(result => {
      if (!active) return;
      setPrefs(result);
      setDraft(fields(result));
      setStatus("idle");
    }).catch(() => {
      if (active) setStatus("loadFailed");
    });
    return () => { active = false; };
  }, [id, attempt]);

  const changes = prefs && draft ? difference(prefs, draft) : {};
  const hasSavedValues = Boolean(prefs?.address || prefs?.selfName || prefs?.tone || prefs?.feedbackStyle);
  const invalid = draft && (Object.keys(limits) as (keyof typeof limits)[]).some(key =>
    (key !== "nickname" || draft.mode === "custom") && draft[key].trim().length > limits[key]);
  const busy = status === "saving" || status === "conflict";

  async function save(reset = false) {
    if (!prefs || prefs.personaId !== id || busy) return;
    setStatus("saving");
    try {
      const result = reset
        ? await resetRolePreferences(id, prefs.revision)
        : await updateRolePreferences(id, prefs.revision, changes);
      setPrefs(result);
      setDraft(fields(result));
      setStatus(reset ? "restored" : "saved");
    } catch (error) {
      const stale = error instanceof Error && "code" in error && error.code === "ROLE_PREFERENCES_CONFLICT";
      setStatus(stale ? "conflict" : "failed");
    }
  }

  return {
    draft, status, busy, hasSavedValues, revision: prefs?.revision,
    canSave: !busy && !invalid && Object.keys(changes).length > 0,
    retry: () => setAttempt(value => value + 1),
    edit(patch: Partial<Draft>) {
      if (busy || !draft) return;
      setDraft({ ...draft, ...patch });
      setStatus("idle");
    },
    save,
  };
}
