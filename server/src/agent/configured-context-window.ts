import { ConversationTrimmer } from "@/services/conversation-trimmer";
import { renderPersonaSection, type PersonaSnapshot } from "./persona-expression";
import { estimateMessageTokens, estimateMessagesTokens, estimateTextTokens, getContextBudgetPolicy } from "@/services/context-budget";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";

export type ConfiguredContextInput = {
  messages: NormalizedChatMessage[];
  requestContextMessages?: NormalizedChatMessage[];
  persona?: PersonaSnapshot;
};
type ConfiguredContextModel = { id: string; maxTokens: number; contextWindow: number };

export const messageText=(message:NormalizedChatMessage)=>getNormalizedMessageText(message)||message.content;
const unsupported=(message:NormalizedChatMessage)=>message.parts?.some(part=>part.type!=="text");

// Private sections have atomic boundaries. In particular, a summary that
// cannot fit must not be converted to an ordinary untagged string.
export function packSystemPreface(
  state: ConfiguredContextInput,
  limit: number,
  renderMemory?: (remaining: number) => string,
) {
  const all = [
    ...(state.requestContextMessages ?? []),
    ...state.messages.slice(0, -1).filter(m => m.role === "system"),
  ].filter(m => m.requestContextScope !== "agent-execution");
  // Preserve live preferences ahead of optional background even when the
  // legacy role scaffold alone could consume the entire preface.
  const kept: NormalizedChatMessage[] = [];
  let remaining = limit;
  function include(message: NormalizedChatMessage) {
    const cost = estimateMessageTokens(message);
    if (!message.content || cost > remaining) return;
    kept.push(message);
    remaining -= cost;
  }
  for (const part of all) {
    if (part.memoryProjection !== "memory" || remaining <= 0) continue;
    include(renderMemory ? { ...part, content: renderMemory(remaining), parts: undefined } : part);
  }
  const optional = all.filter(m => !m.memoryProjection);
  const background = ConversationTrimmer.toTokenBudget(optional, remaining, "head");
  kept.push(...background);
  remaining -= estimateMessagesTokens(background);
  for (const part of all) {
    if (part.memoryProjection === "summary") include(part);
  }
  return kept;
}

function fixedContext(
  state: ConfiguredContextInput,
  model: ConfiguredContextModel,
  renderMemory?: (remaining: number) => string,
) {
  const policy = getContextBudgetPolicy({ name: "plain-chat", model: model.id, params: { maxTokens: model.maxTokens } });
  const messages = state.messages.filter(m => m.requestContextScope !== "agent-execution");
  const latest = messages.at(-1);
  if (!latest) throw Error("Native candidate requires a current user text turn.");
  const preface = (state.requestContextMessages ?? []).filter(m => m.requestContextScope !== "agent-execution");
  const room = model.contextWindow > 0
    ? model.contextWindow - model.maxTokens - estimateMessageTokens(latest)
        - (state.persona ? estimateTextTokens(renderPersonaSection(state.persona.text)) : 0)
    : Infinity;
  const system = packSystemPreface({ ...state, messages }, Math.min(policy.prefaceMaxTokens, room), renderMemory);
  const remaining = room - estimateMessagesTokens(system);
  return { preface, system, messages, latest, room, remaining, policy };
}

export function personaBudget(state: ConfiguredContextInput, model: ConfiguredContextModel) {
  const { remaining, policy } = fixedContext({ ...state, persona: undefined }, model);
  return Math.min(policy.instructionMaxTokens, remaining);
}

/** Consume the canonical thread request context, not the legacy JSON Planner
 * instructions. Keep the current user turn intact and bound preface/history.
 * The legacy candidate remains text-only; Durable explicitly projects current images. */
export const projectConfiguredContextWindow=(state:ConfiguredContextInput,model:ConfiguredContextModel,allowCurrentImages=false,renderMemory?:(remaining:number)=>string)=>{
  const { preface, system, latest, messages, room, remaining, policy } = fixedContext(state, model, renderMemory);
  if(!latest||latest.role!=="user"||(!messageText(latest).trim()&&!(allowCurrentImages&&latest.parts?.some(p=>p.type==="image"))))throw Error("Native candidate requires a current user text turn.");
  if([...preface,...messages.slice(0,-1)].some(unsupported)||(!allowCurrentImages&&unsupported(latest))||latest.parts?.some(p=>p.type==="file"))throw Error("Native candidate has not verified multimodal conversation context.");
  if(preface.some(m=>m.role!=="system"))throw Error("Unexpected non-system thread request context.");
  const systemPrompt=system.map(messageText).join("\n\n");
  if (remaining < 0) throw Error("Required native conversation context exceeds the model window.");
  const history=ConversationTrimmer.toTokenBudget(messages.slice(0,-1).filter(m=>m.role!=="system"),Math.min(remaining,policy.historyMaxTokens),"tail");
  // A later revision can change length. Leave the exact space still available
  // after this turn, its Skill text, persona, attachments and retained history.
  const prefaceBudget = Math.min(
    policy.prefaceMaxTokens,
    room - estimateMessagesTokens(history),
  );
  return {systemPrompt,latest,history,prefaceBudget};
};
