import { get, patch, post } from "../lib/request";

export interface InteractionPreferences {
  personaId: string;
  revision: number;
  address?: { mode: "custom"; text: string } | { mode: "none" };
  selfName?: string;
  tone?: string;
  feedbackStyle?: string;
}

type Editable = Omit<InteractionPreferences, "personaId" | "revision">;
export type PreferenceChanges = { [K in keyof Editable]?: Editable[K] | null };

const path = (id: string) => `/roles/${encodeURIComponent(id)}/preferences`;

export const getRolePreferences = (id: string) =>
  get<InteractionPreferences>(path(id));

export const updateRolePreferences = (id: string, expectedRevision: number, changes: PreferenceChanges) =>
  patch<InteractionPreferences>(path(id), { expectedRevision, changes });

export const resetRolePreferences = (id: string, expectedRevision: number) =>
  post<InteractionPreferences>(path(id) + "/reset", { expectedRevision });
