import { auxiliaryTasks, type AuxiliaryDecision, type AuxiliaryTask, type InputUnits } from "./auxiliary-budget.js";
import { beforeModelSend } from "./request-guard.js";
import { agentLanguageModelBindings } from "./repository.js";
import { resolveLanguageModel } from "./pi-runtime.js";
import type { Message } from "pi-ai-durable";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol.js";

type UtilityMessage = Pick<NormalizedChatMessage, "role" | "content" | "parts">;
type UtilityOptions = ({ task: AuxiliaryTask; maxTokens?: number } | { task?: never; maxTokens: number }) & {
  units?: InputUnits;
  onDecision?: (decision: AuxiliaryDecision) => void;
  temperature?: number;
  signal?: AbortSignal;
  [beforeModelSend]?: () => void;
};

/** Account-owned auxiliary text generation. No old role or Main fallback. */
export const utilityModel = {
  async *streamText(userId: number, messages: readonly UtilityMessage[], options: UtilityOptions): AsyncGenerator<string> {
    const selected = agentLanguageModelBindings.get(userId).utility;
    if (!selected) throw Error("Auxiliary model is not configured");
    if(messages.some(m=>m.parts?.some(p=>p.type!=="text")))throw Error("Auxiliary model accepts text only");
    const maxTokens = options.task === undefined
      ? options.maxTokens
      : options.maxTokens ?? auxiliaryTasks[options.task].tokens;
    const binding = resolveLanguageModel(userId, selected.providerId, selected.modelId, {
      input: ["text"], reasoning: false, contextWindow: 0, maxTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
    const systemPrompt = messages.filter(message => message.role === "system").map(message => message.content).join("\n\n");
    const deadline = AbortSignal.timeout(60_000);
    const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const history = messages.filter(message=>message.role!=="system").map((message):Message=>{
      if(message.role==="user")return {role:"user",content:message.content,timestamp:Date.now()};
      return {role:"assistant",content:[{type:"text",text:message.content}],api:binding.model.api,provider:binding.model.provider,model:binding.model.id,timestamp:Date.now(),stopReason:"stop",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
    });
    const stream = binding.stream({ systemPrompt, messages: history }, {
      task: options.task, units: options.units, onDecision: options.onDecision,
      maxTokens: options.maxTokens, temperature: options.temperature, maxRetries: 0,
      signal, [beforeModelSend]: options[beforeModelSend],
    });
    for await(const event of stream)if(event.type==="text_delta")yield event.delta;
    const result = await stream.result();
    signal.throwIfAborted();
    if (result.stopReason !== "stop") throw Error("Auxiliary model did not complete: " + result.stopReason);
    if (!result.content.some(part=>part.type==="text"&&part.text.trim())) throw Error("Auxiliary model returned no text");
  },
  async generateText(userId:number,messages:readonly UtilityMessage[],options:UtilityOptions):Promise<string>{
    let output="";
    for await(const delta of utilityModel.streamText(userId,messages,options))output+=delta;
    return output.trim();
  },
};
