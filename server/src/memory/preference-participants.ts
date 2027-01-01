import { getSqlite } from "@/db";

// Only names can veto ambiguous text. Never fetch persona prompts, settings,
// or a new selection in place of the revision captured by the original Run.
// Activation is separate from publication. Keep disabled names as vetoes.
export function preferenceParticipants(owner: number, pinnedName?: string) {
  const names = getSqlite().prepare<[number], { name: string }>(
    "SELECT name FROM roles WHERE user_id=? AND status='active'",
  ).all(owner).map(row => row.name);
  if (pinnedName && !names.includes(pinnedName)) names.push(pinnedName);
  return names;
}
