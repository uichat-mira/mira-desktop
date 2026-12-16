import { ConversationTrimmer } from "@/services/conversation-trimmer";
import { estimateMessagesTokens, getContextBudgetPolicy } from "@/services/context-budget";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";

export type ConfiguredContextInput = { messages: NormalizedChatMessage[]; requestContextMessages?: NormalizedChatMessage[] };
type ConfiguredContextModel = { id: string; maxTokens: number; contextWindow: number };

export const messageText=(message:NormalizedChatMessage)=>getNormalizedMessageText(message)||message.content;
const unsupported=(message:NormalizedChatMessage)=>message.parts?.some(part=>part.type!=="text");

/** Consume the canonical thread request context, not the legacy JSON Planner
 * instructions. Keep the current user turn intact and bound preface/history.
 * The legacy candidate remains text-only; Durable explicitly projects current images. */
export const projectConfiguredContextWindow=(state:ConfiguredContextInput,model:ConfiguredContextModel,allowCurrentImages=false)=>{
  const preface=(state.requestContextMessages??[]).filter(m=>m.requestContextScope!=="agent-execution");
  const messages=state.messages.filter(m=>m.requestContextScope!=="agent-execution");
  const latest=messages.at(-1);
  if(!latest||latest.role!=="user"||(!messageText(latest).trim()&&!(allowCurrentImages&&latest.parts?.some(p=>p.type==="image"))))throw Error("Native candidate requires a current user text turn.");
  if([...preface,...messages.slice(0,-1)].some(unsupported)||(!allowCurrentImages&&unsupported(latest))||latest.parts?.some(p=>p.type==="file"))throw Error("Native candidate has not verified multimodal conversation context.");
  if(preface.some(m=>m.role!=="system"))throw Error("Unexpected non-system thread request context.");
  const policy=getContextBudgetPolicy({name:"plain-chat",model:model.id,params:{maxTokens:model.maxTokens}});
  const system=ConversationTrimmer.toTokenBudget([...preface,...messages.slice(0,-1).filter(m=>m.role==="system")],policy.prefaceMaxTokens,"head");
  const systemPrompt=system.map(messageText).join("\n\n");
  // Pi represents unknown context windows with zero. In that case apply the
  // existing app history cap, not a fabricated provider capacity.
  const available=model.contextWindow>0?Math.max(0,model.contextWindow-model.maxTokens-estimateMessagesTokens([...system,latest])):policy.historyMaxTokens;
  if(model.contextWindow>0&&estimateMessagesTokens([...system,latest])>model.contextWindow-model.maxTokens)throw Error("Required native conversation context exceeds the model window.");
  const history=ConversationTrimmer.toTokenBudget(messages.slice(0,-1).filter(m=>m.role!=="system"),Math.min(available,policy.historyMaxTokens),"tail");
  return {systemPrompt,latest,history};
};
