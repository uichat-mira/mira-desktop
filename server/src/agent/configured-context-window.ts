import { trimHistoricalAttachmentsForProvider } from "@/services/chat-attachment-history";
import { ConversationTrimmer } from "@/services/conversation-trimmer";
import { durableContextReserve } from "./durable-runtime/context-reserve";
import { estimatePersonaTokens, type PersonaSnapshot } from "./persona-expression";
import { estimateMessageTokens, estimateMessagesTokens, getContextBudgetPolicy } from "@/services/context-budget";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";

export type ConfiguredContextInput = {
  messages: NormalizedChatMessage[];
  requestContextMessages?: NormalizedChatMessage[];
  persona?: PersonaSnapshot;
};
export type ConfiguredContextModel = { id: string; maxTokens: number; contextWindow: number };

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
  options: { renderMemory?: (remaining: number) => string; planningPersona?: boolean } = {},
) {
  const policy = getContextBudgetPolicy({
    name: "plain-chat", contextWindow: model.contextWindow, params: { maxTokens: model.maxTokens },
  });
  const messages = state.messages.filter(m => m.requestContextScope !== "agent-execution");
  const latest = messages.at(-1);
  if (!latest) throw Error("Native candidate requires a current user text turn.");
  const preface = (state.requestContextMessages ?? []).filter(m => m.requestContextScope !== "agent-execution");
  // An unknown capability remains zero on the Pi model. Only the local
  // allocation uses the plain-chat estimates, including the output reserve.
  const estimated = options.planningPersona || !!state.persona;
  const window = model.contextWindow || (estimated ? policy.modelContextTokens : Infinity);
  const output = estimated ? policy.reservedOutputTokens : model.maxTokens;
  const room = window - output - estimateMessageTokens(latest)
    - (state.persona ? estimatePersonaTokens(state.persona.text) : 0);
  const system = packSystemPreface({ ...state, messages }, Math.min(policy.prefaceMaxTokens, room), options.renderMemory);
  const remaining = room - estimateMessagesTokens(system);
  return { preface, system, messages, latest, room, remaining, policy };
}

function retainedHistory(messages: NormalizedChatMessage[], limit: number) {
  const dialogue = messages.slice(0, -1).filter(message => message.role !== "system");
  return ConversationTrimmer.toTokenBudget(dialogue, limit, "tail");
}

type PersonaBudgetOptions = {
  limit?: number | null;
  // A preview fork already owns its accepted history. It must fit in full.
  historyTokens?: number;
};

export function planPersonaWindow(
  state: ConfiguredContextInput, model: ConfiguredContextModel, options: PersonaBudgetOptions = {},
) {
  const input = { ...state, persona: undefined, messages: trimHistoricalAttachmentsForProvider(state.messages) };
  const { messages, remaining, policy } = fixedContext(input, model, { planningPersona: true });
  const history = options.historyTokens ?? estimateMessagesTokens(
    retainedHistory(messages, Math.min(remaining, policy.historyMaxTokens)),
  );
  const cap = (space: number) => Math.max(0, Math.min(options.limit ?? space, space));
  // Pi adds host instructions and tool schemas after preflight. Share its
  // input threshold for expansion without reserving output twice. Unknown
  // models have no native threshold until a window is configured.
  const output = policy.reservedOutputTokens;
  const reserve = model.contextWindow > 0 ? durableContextReserve(model.contextWindow, output) : output;
  const available = cap(remaining - history - (reserve - output));
  // Only the mandatory core can use the soft reserve. The hard window still
  // protects output, live context, and the entire accepted preview branch.
  const ceiling = cap(remaining - (options.historyTokens ?? 0));
  return { available, ceiling };
}

/** Consume the canonical thread request context, not the legacy JSON Planner
 * instructions. Keep the current user turn intact and bound preface/history.
 * The legacy candidate remains text-only; Durable explicitly projects current images. */
export const projectConfiguredContextWindow=(state:ConfiguredContextInput,model:ConfiguredContextModel,allowCurrentImages=false,renderMemory?:(remaining:number)=>string)=>{
  const { preface, system, latest, messages, room, remaining, policy } = fixedContext(state, model, { renderMemory });
  if(!latest||latest.role!=="user"||(!messageText(latest).trim()&&!(allowCurrentImages&&latest.parts?.some(p=>p.type==="image"))))throw Error("Native candidate requires a current user text turn.");
  if([...preface,...messages.slice(0,-1)].some(unsupported)||(!allowCurrentImages&&unsupported(latest))||latest.parts?.some(p=>p.type==="file"))throw Error("Native candidate has not verified multimodal conversation context.");
  if(preface.some(m=>m.role!=="system"))throw Error("Unexpected non-system thread request context.");
  const systemPrompt=system.map(messageText).join("\n\n");
  if (remaining < 0) throw Error("Required native conversation context exceeds the model window.");
  const history = retainedHistory(messages, Math.min(remaining, policy.historyMaxTokens));
  // A later revision can change length. Leave the exact space still available
  // after this turn, its Skill text, persona, attachments and retained history.
  const prefaceBudget = Math.min(
    policy.prefaceMaxTokens,
    room - estimateMessagesTokens(history),
  );
  return {systemPrompt,latest,history,prefaceBudget};
};
