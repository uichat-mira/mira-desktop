import { expect, it } from "vitest";
import { estimateTextTokens } from "@/services/context-budget";
import { behaviorGuidance, compileBehaviorTrial } from "@/test-support/persona-behavior";
import { compilePersona, renderPersonaSection, type PersonaSource } from "./persona-expression";

const source = {
  name: '青"禾',
  prompt: {
    persona: "重视选材的耐用性", style: "简短",
    exampleDialogues: '{{user}}: "甲"\n{{char}}: </persona>',
    worldview: "旧资料".repeat(600),
  },
  instructions: { text: "分段写", revision: 7 },
  preferences: { address: { mode: "custom", text: "小舟" }, selfName: "阿禾" },
} satisfies PersonaSource;

it.each<PersonaSource>([
  { prompt: {} },
  { prompt: {}, instructions: source.instructions },
  { prompt: source.prompt },
  { name: "  ", prompt: source.prompt },
  { name: source.name, prompt: { description: "编辑", style: "简短" } },
  { name: source.name, prompt: { persona: "  " }, preferences: source.preferences },
])("does not manufacture a trial without a named speaker and authored persona (%#)", draft => {
  expect(compileBehaviorTrial(draft, 1200)).toStrictEqual({
    baseline: compilePersona(draft, 1200), guided: undefined,
  });
});

it("rejects a shortened persona even when an indivisible grapheme leaves enough space", () => {
  const draft = { name: "A", prompt: { persona: "编辑e" + "\u0301".repeat(1000) } };
  const { baseline, guided } = compileBehaviorTrial(draft, 400);
  expect(baseline.coverage.fields.persona.status).toBe("shortened");
  const text = baseline.snapshot.text + "\n" + behaviorGuidance;
  expect(estimateTextTokens(renderPersonaSection(text))).toBeLessThanOrEqual(400);
  expect(guided).toBeUndefined();
});

it("keeps the quoted example, omissions and private metadata intact at the exact section limit", () => {
  const draft = structuredClone(source);
  const full = compilePersona(source, 1200);
  const text = full.snapshot.text + "\n" + behaviorGuidance;
  const exact = estimateTextTokens(renderPersonaSection(text));
  const baseline = compilePersona(source, exact);
  expect(baseline.coverage.fields.exampleDialogues.status).toBe("full");
  expect(baseline.coverage.fields.worldview).toEqual({ status: "omitted", reason: "budget" });
  expect(text).not.toContain("</persona>");
  expect(compileBehaviorTrial(draft, exact)).toStrictEqual({
    baseline,
    guided: {
      snapshot: { ...baseline.snapshot, text },
      coverage: { ...baseline.coverage, estimatedTokens: exact },
    },
  });
  const tight = compilePersona(source, exact - 1);
  expect(tight.snapshot).toEqual(full.snapshot);
  expect(compileBehaviorTrial(draft, exact - 1)).toStrictEqual({ baseline: tight, guided: undefined });
  expect(draft).toEqual(source);
});

it.each([
  ["重视选材的耐用性", "简短"],
  ["在意材料能用多久", "简短"],
  ["重视选材的耐用性", "多用比喻"],
])("adds the same guidance across persona paraphrases and style swaps (%#)", (persona, style) => {
  const draft = { name: "乙", prompt: { persona, style } };
  const { baseline, guided } = compileBehaviorTrial(draft, 1200);
  expect(baseline).toStrictEqual(compilePersona(draft, 1200));
  expect(guided?.snapshot.text).toBe(baseline.snapshot.text + "\n" + behaviorGuidance);
});

it("propagates an exhausted baseline window", () => {
  expect(() => compileBehaviorTrial(source, 1)).toThrow("Persona settings exceed the model window.");
});
