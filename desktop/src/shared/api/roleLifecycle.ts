import { post } from "../lib/request";

export function uninstallRole(
  id: string, expectedGeneration: number, expectedRevision: number, preferences: "keep" | "clear",
) {
  return post<{ personaId: string; retainedId: string | null }>(
    `/roles/${encodeURIComponent(id)}/uninstall`,
    { expectedGeneration, expectedRevision, preferences, confirmed: true },
  );
}
