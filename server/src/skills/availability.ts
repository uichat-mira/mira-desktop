// AGT-091.2-A: preserve business data and historical messages, but prevent new
// activation of retired or suspended product Skill identities.
const unavailableSkillIds = new Set(["miradocs", "fertility-assessment", "fertility-report"]);

export const isUnavailableSkillId = (id: string) =>
  unavailableSkillIds.has(id.trim().toLowerCase());
