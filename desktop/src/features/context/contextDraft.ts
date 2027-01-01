import { CONTEXT_SECTIONS, type ContextPreferences, type ContextSection } from "@ui-chat-mira/core/context-preferences";

type Priority = "low" | "normal" | "high" | "auto";
type Unit = "auto" | "maxTokens" | "percent";
export type SectionDraft = { priority: Priority; unit: Unit; value: string };

export function toDraft(settings: ContextPreferences) {
  const sections = {} as Record<ContextSection, SectionDraft>;
  for (const key of CONTEXT_SECTIONS) {
    const rule = settings[key];
    sections[key] = {
      priority: rule?.priority ?? "auto",
      unit: rule?.percent !== undefined ? "percent" : rule?.maxTokens !== undefined ? "maxTokens" : "auto",
      value: String(rule?.percent ?? rule?.maxTokens ?? ""),
    };
  }
  return {
    sections,
    reply: settings.replyMaxTokens?.toString() ?? "",
    answer: settings.preferAnswer === undefined ? "auto" : settings.preferAnswer ? "long" : "normal",
  };
}

export type Draft = ReturnType<typeof toDraft>;

function positive(value: string) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

export function parseDraft(draft: Draft, knownWindow: boolean) {
  const settings: ContextPreferences = {};
  const errors = new Set<ContextSection | "reply">();
  if (draft.reply) {
    if (positive(draft.reply)) settings.replyMaxTokens = Number(draft.reply);
    else errors.add("reply");
  }
  if (draft.answer !== "auto") settings.preferAnswer = draft.answer === "long";
  for (const key of CONTEXT_SECTIONS) {
    const { priority, unit, value } = draft.sections[key];
    if (unit === "auto" && priority === "auto") continue;
    if (unit !== "auto" && (!positive(value) || (unit === "percent" && (!knownWindow || Number(value) > 100)))) {
      errors.add(key);
    }
    const limit = unit === "auto" ? {} : { [unit]: Number(value) };
    if (key === "tools") settings.tools = limit;
    else settings[key] = { ...limit, ...(priority !== "auto" && { priority }) };
  }
  return { settings, errors };
}
