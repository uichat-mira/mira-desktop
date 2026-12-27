import type { PersonaSnapshot } from "../persona-expression";

// Pi persists the named section and replays it on recovery/compaction.
// Only expand the exact host slot, never markers in text or tool results.
export const personaSlot = (runId: string) => "[[mira:persona:" + runId + "]]";

export function projectPersona(runId: string, persona: PersonaSnapshot | undefined, slot: string) {
  if (!persona || slot !== "<persona>\n" + personaSlot(runId) + "\n</persona>") return null;
  return "<persona>\n" + persona.text + "\n</persona>";
}

const settingLabel = /(?:称呼(?:我|他|她|用户)?|自称|昵称|语气|相处设置|提出不同意见|叫我|叫他|叫她|call (?:me|them)|nickname|tone)[\s\\":：为是“”']*$/iu;
const nameBoundary = /[^\p{L}\p{N}]/u;

// A model may copy a setting into tool arguments or an assistant message.
// Protect literal echoes without treating common short words like 我/自然
// as secrets wherever they occur in the task.
export function redactSettings(persona: PersonaSnapshot, text: string, userText = "") {
  for (const term of persona.privateTerms ?? []) {
    if (!term) continue;
    const length = Array.from(term).length;
    const original = userText.includes(term);
    for (const copy of new Set([term, JSON.stringify(term).slice(1, -1)])) {
      if (!text.includes(copy)) continue;
      text = text.replaceAll(copy, (value, index: number) => {
        const before = text.slice(Math.max(0, index - 28), index);
        const addressed = term === persona.privateAddress && length > 1 &&
          (!before || nameBoundary.test(before.at(-1)!)) &&
          nameBoundary.test(text[index + value.length] ?? " ");
        return settingLabel.test(before) || (!original && (addressed || length >= 4)) ? "[private]" : value;
      });
    }
  }
  return text;
}
