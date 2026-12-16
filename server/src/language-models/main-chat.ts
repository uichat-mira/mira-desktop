import { Readable } from "node:stream";
import { assistantDoneChunk, assistantErrorChunk, assistantFinishChunks, assistantTextDeltaChunk, assistantTextEndChunk, assistantTextStartChunks, createAssistantTextStream, type AssistantStreamFinishReason } from "@/services/chat-stream-events";
import { resolveMainModel } from "./main-model";
import { prepareDurableImageMessages, projectDurableContext } from "@/agent/durable-runtime/configured-context";
import { resolveMessagesForGenerate } from "@/services/chat-file-context.service";
import { trimHistoricalAttachmentsForProvider } from "@/services/chat-attachment-history";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";

type PersistedChatStreamInput = {
  threadId: string;
  userId: number;
  userMessageId: string;
  assistantMessageId: string;
  messages: NormalizedChatMessage[];
  params?: Record<string, unknown>;
  preludeChunks?: string[];
  onComplete?: (input: {answer:string;finishReason:AssistantStreamFinishReason}) => Promise<void> | void;
};

export const mainChat = {
  async *streamText(userId: number, messages: NormalizedChatMessage[], params?: Record<string, unknown>, signal?: AbortSignal): AsyncGenerator<string> {
    signal?.throwIfAborted();
    const binding = resolveMainModel(userId, params);
    const withFiles = await resolveMessagesForGenerate(trimHistoricalAttachmentsForProvider(messages));
    const prepared = await prepareDurableImageMessages(withFiles, binding.sourceModel, false);
    const {systemPrompt, history, prompt} = projectDurableContext({messages:prepared}, binding.sourceModel);
    const stream = binding.models.streamSimple(binding.sourceModel, {
      systemPrompt, messages:[...history,{role:"user",content:prompt,timestamp:Date.now()}],
    }, {signal, reasoning:binding.effort.defaultLevel==="off"?undefined:binding.effort.defaultLevel,maxRetries:0});
    for await(const event of stream) if(event.type==="text_delta") yield event.delta;
    const result = await stream.result();
    signal?.throwIfAborted();
    if(result.stopReason!=="stop") throw Error("Main model did not complete: "+result.stopReason);
    if(!result.content.some(p=>p.type==="text"&&p.text.trim())) throw Error("Model returned empty assistant response");
  },
  createStream(userId:number,messages:NormalizedChatMessage[]) {
    return createAssistantTextStream(()=>mainChat.streamText(userId,messages),{includeStartStep:true});
  },
  createPersistedChatStream(input:PersistedChatStreamInput) {
    return Readable.from((async function*(){
      let answer="";
      try {
        yield* input.preludeChunks??[];
        yield* assistantTextStartChunks({messageId:input.assistantMessageId,includeStartStep:true});
        for await(const delta of mainChat.streamText(input.userId,input.messages,input.params)){
          if(!delta)continue;
          answer+=delta;
          yield assistantTextDeltaChunk(delta);
        }
        if(!answer.trim())throw Error("Model returned empty assistant response");
        yield assistantTextEndChunk();
        await input.onComplete?.({answer,finishReason:"stop"});
        yield* assistantFinishChunks({finishReason:"stop",isContinued:false,includeDone:true});
      }catch(error){
        await input.onComplete?.({answer,finishReason:"error"});
        yield assistantErrorChunk(error instanceof Error?error.message:String(error));
        yield* assistantFinishChunks({finishReason:"error",isContinued:false,includeDone:false});
        yield assistantDoneChunk();
      }
    })());
  },

};
