import { get, patch } from "../lib/request";

export interface PersonaChoice {
  roleId: string | null;
  revisionId: string | null;
  name: string | null;
  avatarId: string | null;
}
export type PersonaSelection = PersonaChoice & { generation: number };

function path(threadId: string | null) {
  return threadId ? `/threads/${encodeURIComponent(threadId)}/persona` : "/roles/default-persona";
}

export const getPersonaSelection = (threadId: string | null) =>
  get<PersonaSelection>(path(threadId));

export const updatePersonaSelection = (
  threadId: string | null, expectedGeneration: number, { roleId, revisionId }: PersonaChoice,
) => patch<PersonaSelection>(path(threadId), { expectedGeneration, roleId, revisionId });

export const getPersonaAvatar = (sha256: string) =>
  get<{ mediaType: "image/png" | "image/webp"; base64: string }>(`/roles/persona-avatar/${sha256}`);
