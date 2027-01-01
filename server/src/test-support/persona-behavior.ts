import { compilePersona, renderPersonaSection, type PersonaSource } from "@/agent/persona-expression";
import { estimateTextTokens } from "@/services/context-budget";

export const behaviorGuidance =
  "有多种合适的回应时，按人设的关注和取舍决定说什么、说到哪里。用表达风格决定怎么说。判断以当下的事实和语境为准。";

export function compileBehaviorTrial(source: PersonaSource, budget: number) {
  // Allocate the author's entire draft first. Guidance must never displace an example or core field.
  const baseline = compilePersona(source, budget);
  const { snapshot, coverage } = baseline;
  if (!source.name?.trim() || coverage.fields.persona.status !== "full") {
    return { baseline, guided: undefined };
  }

  const text = snapshot.text + "\n" + behaviorGuidance;
  const estimatedTokens = estimateTextTokens(renderPersonaSection(text));
  const guided = estimatedTokens <= budget ? {
    ...baseline,
    snapshot: { ...snapshot, text },
    coverage: { ...coverage, estimatedTokens },
  } : undefined;
  return { baseline, guided };
}
