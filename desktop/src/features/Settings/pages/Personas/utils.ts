import type { RoleHistory } from "@/shared/api/roles";
import type { TFunction } from "i18next";
import type { RoleDraft, RoleLlmProfile, RoleStatus } from "./types";

export const ROLE_NAME_LIMIT = 50;

export interface RoleFormErrors {
  name?: string;
  summary?: string;
}

export interface RoleFormDraft {
  name: string;
  summary: string;
  prompt: RoleDraft;
}

const LLM_PROFILE_KEYS = [
  "temperature",
  "topP",
  "topK",
  "maxTokens",
  "frequencyPenalty",
  "presencePenalty",
] as const;

export function normalizeLlmProfile(
  profile: RoleLlmProfile | undefined,
): RoleLlmProfile {
  const nextProfile = profile ?? {};
  const normalized: RoleLlmProfile = {};

  for (const key of LLM_PROFILE_KEYS) {
    const value = nextProfile[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      normalized[key] = value;
    }
  }

  return normalized;
}

export function patchLlmProfileNumber(
  profile: RoleLlmProfile,
  key: keyof RoleLlmProfile,
  rawValue: string,
): RoleLlmProfile {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    const { [key]: _removed, ...rest } = profile;
    return rest;
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return profile;
  }

  return {
    ...profile,
    [key]: parsed,
  };
}

export function summarizeLlmProfile(
  t: TFunction,
  profile: RoleLlmProfile,
): string {
  const normalized = normalizeLlmProfile(profile);
  const summaryParts = [
    typeof normalized.temperature === "number"
      ? `${t("llmProfile.fields.temperature.label")} ${normalized.temperature}`
      : null,
    typeof normalized.topP === "number"
      ? `${t("llmProfile.fields.topP.label")} ${normalized.topP}`
      : null,
    typeof normalized.topK === "number"
      ? `${t("llmProfile.fields.topK.label")} ${normalized.topK}`
      : null,
    typeof normalized.maxTokens === "number"
      ? `${t("llmProfile.fields.maxTokens.label")} ${normalized.maxTokens}`
      : null,
    typeof normalized.frequencyPenalty === "number"
      ? `${t("llmProfile.fields.frequencyPenalty.label")} ${normalized.frequencyPenalty}`
      : null,
    typeof normalized.presencePenalty === "number"
      ? `${t("llmProfile.fields.presencePenalty.label")} ${normalized.presencePenalty}`
      : null,
  ].filter((value): value is string => Boolean(value));

  if (summaryParts.length === 0) {
    return t("llmProfile.empty");
  }

  return summaryParts.slice(0, 3).join(" · ");
}

// Presentation only: never persist this label or use it for model input.
export function localRoleLabels<T extends { id: string; name: string }>(roles: T[]) {
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of roles) {
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  if (!repeated.size) return roles;

  // Keep identifiers stable across sorting. Show the full ID on prefix collisions.
  const keys = roles.map(role => role.id.slice(0, 6));
  const short = new Set(keys).size === roles.length;
  return roles.map((role, index) => repeated.has(role.name)
    ? { ...role, name: role.name + " · #" + (short ? keys[index] : role.id) }
    : role);
}

export function statusTone(status: RoleStatus) {
  if (status === "draft") return "muted" as const;
  return "primary" as const;
}

export function isDraftStatus(status: RoleStatus) {
  return status === "draft";
}

export function getStatusLabel(t: TFunction, status: RoleStatus) {
  if (!isDraftStatus(status)) {
    return t("status.published");
  }
  return t("status.draft");
}


export function estimateTokenCount(value: string) {
  const compact = value.trim();
  if (!compact) {
    return 0;
  }

  const cjkMatches = compact.match(/[\u4e00-\u9fff]/g) ?? [];
  const latinMatches =
    compact.replace(/[\u4e00-\u9fff]/g, " ").match(/[A-Za-z0-9_]+/g) ?? [];

  return Math.max(
    1,
    Math.round(cjkMatches.length * 1.1 + latinMatches.join(" ").length / 4),
  );
}

export function validateRoleForm(
  t: TFunction,
  draft: RoleFormDraft,
): RoleFormErrors {
  const errors: RoleFormErrors = {};

  const trimmedName = draft.name.trim();
  if (!trimmedName) {
    errors.name = t("form.errors.nameRequired");
  } else if (trimmedName.length > ROLE_NAME_LIMIT) {
    errors.name = t("form.errors.nameTooLong", { max: ROLE_NAME_LIMIT });
  }

  if (draft.summary.trim().length > 120) {
    errors.summary = t("form.errors.summaryTooLong", { max: 120 });
  }

  return errors;
}

export function isCoreContentEmpty(draft: RoleFormDraft): boolean {
  return (
    !draft.prompt.description.trim() &&
    !draft.prompt.persona.trim() &&
    !draft.prompt.scenario.trim()
  );
}

// The server returns a fresh history snapshot after each mutation. Index it
// once for both version pickers and the pinned selections in the editor.
const labels = new WeakMap<RoleHistory, Map<string, string>>();

export function versionName(history: RoleHistory, id: string) {
  let names = labels.get(history);
  if (!names) {
    names = new Map();
    for (let i = history.versions.length - 1; i >= 0; i--) {
      const version = history.versions[i];
      if (version.status !== "active") continue;
      const source = version.source;
      names.set(version.revisionId, "v" + (names.size + 1) + (source ? " · " + source.version : ""));
    }
    labels.set(history, names);
  }
  return names.get(id) ?? "";
}
