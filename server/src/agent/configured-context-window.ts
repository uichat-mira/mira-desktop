import { ConversationTrimmer } from "@/services/conversation-trimmer";
import type { PersonaSnapshot } from "./persona-expression";
import { estimateMessagesTokens, estimateTextTokens, getContextBudgetPolicy } from "@/services/context-budget";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";

export type ConfiguredContextInput = {
  messages: NormalizedChatMessage[];
  requestContextMessages?: NormalizedChatMessage[];
  persona?: PersonaSnapshot;
};
type ConfiguredContextModel = { id: string; maxTokens: number; contextWindow: number };

export const messageText=(message:NormalizedChatMessage)=>getNormalizedMessageText(message)||message.content;
const unsupported=(message:NormalizedChatMessage)=>message.parts?.some(part=>part.type!=="text");

// The expression is an independent Pi section. Never truncate live memory
// into an unrecognizable fragment that can no longer be replaced on dispatch.
function fixedContext(state: ConfiguredContextInput, model: ConfiguredContextModel, withPersona: boolean) {
  const policy = getContextBudgetPolicy({ name: "plain-chat", model: model.id, params: { maxTokens: model.maxTokens } });
  const messages = state.messages.filter(m => m.requestContextScope !== "agent-execution");
  const latest = messages.at(-1);
  if (!latest) throw Error("Native candidate requires a current user text turn.");
  const preface = (state.requestContextMessages ?? []).filter(m => m.requestContextScope !== "agent-execution");
  const all = [...preface, ...messages.slice(0, -1).filter(m => m.role === "system")];
  const live = withPersona ? all.filter(m => m.memoryProjection === "memory") : [];
  const remaining = policy.prefaceMaxTokens - estimateMessagesTokens(live);
  const optional = live.length ? all.filter(m => m.memoryProjection !== "memory") : all;
  const kept = ConversationTrimmer.toTokenBudget(optional, remaining, "head");
  // The trimmer returns a new, untagged final message if it cuts a field.
  // A partial summary cannot be swapped for its revocable Pi marker.
  const last = optional[kept.length - 1];
  if (withPersona && last?.memoryProjection === "summary" && kept.at(-1)?.content !== last.content) {
    kept.pop();
  }
  const system = [...live, ...kept];
  const available = model.contextWindow > 0
    ? model.contextWindow - model.maxTokens - estimateMessagesTokens([...system, latest])
    : Infinity;
  return { preface, system, messages, latest, available, policy };
}

export function personaBudget(state: ConfiguredContextInput, model: ConfiguredContextModel) {
  const { available, policy } = fixedContext(state, model, true);
  return Math.min(policy.instructionMaxTokens, available);
}

/** Consume the canonical thread request context, not the legacy JSON Planner
 * instructions. Keep the current user turn intact and bound preface/history.
 * The legacy candidate remains text-only; Durable explicitly projects current images. */
export const projectConfiguredContextWindow=(state:ConfiguredContextInput,model:ConfiguredContextModel,allowCurrentImages=false)=>{
  const { preface, system, latest, messages, available, policy } = fixedContext(state, model, !!state.persona);
  if(!latest||latest.role!=="user"||(!messageText(latest).trim()&&!(allowCurrentImages&&latest.parts?.some(p=>p.type==="image"))))throw Error("Native candidate requires a current user text turn.");
  if([...preface,...messages.slice(0,-1)].some(unsupported)||(!allowCurrentImages&&unsupported(latest))||latest.parts?.some(p=>p.type==="file"))throw Error("Native candidate has not verified multimodal conversation context.");
  if(preface.some(m=>m.role!=="system"))throw Error("Unexpected non-system thread request context.");
  const systemPrompt=system.map(messageText).join("\n\n");
  const remaining = available - (state.persona ? estimateTextTokens(state.persona.text) : 0);
  if (remaining < 0) throw Error("Required native conversation context exceeds the model window.");
  const history=ConversationTrimmer.toTokenBudget(messages.slice(0,-1).filter(m=>m.role!=="system"),Math.min(remaining,policy.historyMaxTokens),"tail");
  return {systemPrompt,latest,history};
};
