import type { InteractionPreferences } from "./rolePreferences";
import { del, get, patch, post } from "../lib/request";

export function uninstallRole(
  id: string, expectedGeneration: number, expectedRevision: number, preferences: "keep" | "clear",
) {
  return post<{ personaId: string; retainedId: string | null }>(
    `/roles/${encodeURIComponent(id)}/uninstall`,
    { expectedGeneration, expectedRevision, preferences, confirmed: true },
  );
}

export interface RoleActivation {
  enabled: boolean;
  generation: number;
  activeRuns: number;
}

export interface RetainedPreferences {
  retainedId: string;
  name: string;
  savedAt: string;
  preferences: Omit<InteractionPreferences, "personaId" | "revision">;
}

const activationPath = (id: string) => `/roles/${encodeURIComponent(id)}/activation`;

export const getRoleActivation = (id: string) => get<RoleActivation>(activationPath(id));

export const setRoleActivation = (id: string, expectedGeneration: number, enabled: boolean) =>
  patch<RoleActivation>(activationPath(id), { expectedGeneration, enabled });

export const listRetainedPreferences = () =>
  get<RetainedPreferences[]>("/roles/retained-preferences");

export const discardRetainedPreferences = (retainedId: string) =>
  del<{ deleted: true }>(`/roles/retained-preferences/${encodeURIComponent(retainedId)}`);

export const restoreRolePreferences = (
  id: string, expectedGeneration: number, expectedRevision: number, retainedId: string,
) => post<InteractionPreferences>(`/roles/${encodeURIComponent(id)}/restore-preferences`, {
  expectedGeneration, expectedRevision, retainedId, confirmed: true,
});
