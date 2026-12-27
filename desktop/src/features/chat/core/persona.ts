import type { PersonaChoice } from "@/shared/api/personaSelection";

// Whitelist only the display fields carried by an owner-validated binding.
export function readPersona(value: unknown): PersonaChoice | undefined {
  const p = value as Partial<PersonaChoice> | undefined;
  if (!p || typeof p.name !== "string" || !p.name ||
    typeof p.roleId !== "string" || typeof p.revisionId !== "string") return;
  return {
    name: p.name, roleId: p.roleId, revisionId: p.revisionId,
    avatarId: typeof p.avatarId === "string" ? p.avatarId : null,
  };
}
