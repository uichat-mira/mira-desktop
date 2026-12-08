import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { ConversationTrimmer } from "@/services/conversation-trimmer";
import { estimateMessagesTokens, getContextBudgetPolicy } from "@/services/context-budget";
import { getNormalizedMessageText, type NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";
import type { AgentNodeState } from "../node-runtime";
import type { NativeLoopConnection } from "./engine";

const messageText=(message:NormalizedChatMessage)=>getNormalizedMessageText(message)||message.content;
const unsupported=(message:NormalizedChatMessage)=>message.parts?.some(part=>part.type!=="text");

/** Consume the canonical thread request context, not the legacy JSON Planner
 * instructions. Keep the current user turn intact and bound preface/history.
 * The legacy candidate remains text-only; Durable explicitly projects current images. */
export const projectConfiguredContextWindow=(state:Pick<AgentNodeState,"messages"|"requestContextMessages">,model:NativeLoopConnection["model"],allowCurrentImages=false)=>{
  const preface=(state.requestContextMessages??[]).filter(m=>m.requestContextScope!=="agent-execution");
  const messages=state.messages.filter(m=>m.requestContextScope!=="agent-execution");
  const latest=messages.at(-1);
  if(!latest||latest.role!=="user"||(!messageText(latest).trim()&&!(allowCurrentImages&&latest.parts?.some(p=>p.type==="image"))))throw Error("Native candidate requires a current user text turn.");
  if([...preface,...messages.slice(0,-1)].some(unsupported)||(!allowCurrentImages&&unsupported(latest))||latest.parts?.some(p=>p.type==="file"))throw Error("Native candidate has not verified multimodal conversation context.");
  if(preface.some(m=>m.role!=="system"))throw Error("Unexpected non-system thread request context.");
  const policy=getContextBudgetPolicy({name:"plain-chat",model:model.id,params:{maxTokens:model.maxTokens}});
  const system=ConversationTrimmer.toTokenBudget([...preface,...messages.slice(0,-1).filter(m=>m.role==="system")],policy.prefaceMaxTokens,"head");
  const systemPrompt=system.map(messageText).join("\n\n");
  const available=Math.max(0,model.contextWindow-model.maxTokens-estimateMessagesTokens([...system,latest]));
  if(estimateMessagesTokens([...system,latest])>model.contextWindow-model.maxTokens)throw Error("Required native conversation context exceeds the model window.");
  const history=ConversationTrimmer.toTokenBudget(messages.slice(0,-1).filter(m=>m.role!=="system"),Math.min(available,policy.historyMaxTokens),"tail").map((m):AgentMessage=>{
    if(m.role==="user")return {role:"user",content:messageText(m),timestamp:0};
    // Historical assistant text is conversation context, not a new model call.
    const item:AssistantMessage={role:"assistant",content:[{type:"text",text:messageText(m)}],api:model.api,provider:model.provider,model:model.id,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:0};
    return item;
  });
  return {systemPrompt,latest,history};
};

export const projectConfiguredNativeContext=(state:Pick<AgentNodeState,"messages"|"requestContextMessages">,model:NativeLoopConnection["model"])=>{
  const {systemPrompt,latest,history}=projectConfiguredContextWindow(state,model);
  return {systemPrompt,prompt:messageText(latest),history};
};
