import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { projectConfiguredContextWindow, messageText, type ConfiguredContextInput } from "../configured-context-window";
import type { NativeLoopConnection } from "./engine";

export const projectConfiguredNativeContext=(state:ConfiguredContextInput,model:NativeLoopConnection["model"])=>{
  const {systemPrompt,latest,history}=projectConfiguredContextWindow(state,model);
  return {systemPrompt,prompt:messageText(latest),history:history.map((m):AgentMessage=>{
    if(m.role==="user")return {role:"user",content:messageText(m),timestamp:0};
    // Historical assistant text is conversation context, not a new model call.
    const item:AssistantMessage={role:"assistant",content:[{type:"text",text:messageText(m)}],api:model.api,provider:model.provider,model:model.id,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:0};
    return item;
  })};
};
