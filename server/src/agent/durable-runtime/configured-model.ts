import { hasRetiredSkillDirective } from "./retired-skill-directive";
import type { ModelEffort } from "@ui-chat-mira/core/agent-effort";
import { resolveMainModel } from "@/language-models/main-model";
import { agentLanguageModelBindings } from "@/language-models/repository";
import { prepareDurableImageMessages, projectDurableContext } from "./configured-context";
import { compileTurnPersona } from "@/services/turn-persona";
import { ContextSpaceError, type ConfiguredContextInput } from "../configured-context-window";
import type { PersonaSource } from "../persona-expression";
import { openDurableCandidate, type DurableCandidateOwner } from "./session";

export function resolveDurableMainModel(userId: number, includeChild = true, mainOverrides?: Record<string, unknown>, guard?: Parameters<typeof resolveMainModel>[2]) {
  const main = resolveMainModel(userId, mainOverrides, guard);
  return { ...main, childModel: includeChild ? main.model : undefined, childEffort: includeChild ? main.effort : undefined };
}

/** Validate the same account-owned model and context before committing a turn. */
export async function preflightConfiguredDurableChat(input: ConfiguredContextInput & { userId: number; params?: Record<string, unknown>; personaSource?: PersonaSource }) {
  if (hasRetiredSkillDirective(input.requestContextMessages)) throw Error("This skill flow has been retired.");
  const binding = resolveDurableMainModel(input.userId, true, input.params);
  const messages = await prepareDurableImageMessages(input.messages, binding.sourceModel);
  const compiled = input.personaSource
    ? compileTurnPersona(input.userId, input.personaSource, { ...input, messages }, binding.sourceModel)
    : undefined;
  const persona = compiled?.snapshot ?? input.persona;
  const { deficit } = projectDurableContext({ ...input, messages, persona }, binding.sourceModel);
  if (binding.sourceModel.contextWindow && deficit) throw new ContextSpaceError(deficit);
  return {
    messages, persona, personaCoverage: compiled?.coverage,
    durableChildEnabled: true, nativeModelProvider: binding.model.provider,
    effortModels: { main: binding.effort, child: binding.childEffort },
  };
}

export function configuredMainEffort(userId: number): ModelEffort {
  if (!agentLanguageModelBindings.get(userId).main) return {levels:[],defaultLevel:"off"};
  return resolveDurableMainModel(userId, false).effort;
}

/** Not reachable from the default product runtime or an HTTP route. */
export function openConfiguredDurableMain(input: {storageRoot: string; owner: DurableCandidateOwner}) {
  return openDurableCandidate({ ...input, ...resolveDurableMainModel(input.owner.userId, false) });
}
