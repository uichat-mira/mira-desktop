import { readSkillDirectiveFromRequestContext } from "@/skills/flow/context";
import { createModels, createProvider, getSupportedThinkingLevels, type Model, type Api, type ThinkingLevelMap } from "pi-ai-durable";
import { AGENT_EFFORT_LEVELS, type ModelEffort } from "@ui-chat-mira/core/agent-effort";
import { openAICompletionsApi } from "pi-ai-durable/api/openai-completions.lazy";
import { getBuiltinModels, getBuiltinProviders } from "pi-ai-durable/providers/all";
import { modelConfigRepository, providerModelRepository } from "@/db/repositories";
import { getProviderDefinition } from "@/providers/catalog";
import { resolveChatBaseUrl } from "@/services/provider-proxy.service/chat-adapters";
import { createProxyAwareFetch, normalizeOpenAICompatibleBaseUrl } from "@/services/openai-compatible-provider";
import { prepareDurableImageMessages, projectDurableContext } from "./configured-context";
import type { ConfiguredContextInput } from "../configured-context-window";
import { toOpenAICompatibleChatOptions } from "@/services/provider-proxy.service/params";
import { createInvocationInputHash } from "../approval-fingerprint";
import { resolveConfiguredPiModel } from "@/services/configured-pi-model";
import { openDurableCandidate, type DurableCandidateOwner } from "./session";

// Pi AI's OpenAI SDK bounds response-header acquisition, not an open
// response body. Bound only outstanding body reads at the transport boundary.
// Use the SDK's 10-minute default unless a native caller supplies a timeout;
// every successful read starts a fresh idle interval, not a Run deadline.
const MODEL_RESPONSE_IDLE_MS = 600_000;
function withModelBodyIdleTimeout(fetcher:typeof globalThis.fetch, idleMs=MODEL_RESPONSE_IDLE_MS):typeof globalThis.fetch {
  if(!Number.isSafeInteger(idleMs)||idleMs<1)throw Error("Invalid model response timeout.");
  return async(input,init)=>{
    const transport=new AbortController();
    const caller=init?.signal??(input instanceof Request?input.signal:undefined);
    const signal=caller?AbortSignal.any([caller,transport.signal]):transport.signal;
    const response=await fetcher(input,{...init,signal});
    if(!response.body)return response;
    const reader=response.body.getReader();
    let cancelled=false;
    const body=new ReadableStream<Uint8Array>({
      async pull(output){
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{
          const read=await Promise.race([reader.read(),new Promise<never>((_,reject)=>{
            timer=setTimeout(()=>reject(Error("Model response idle timeout after "+idleMs+"ms")),idleMs);
            timer.unref?.();
          })]);
          if(cancelled)return;
          if(read.done)output.close();else output.enqueue(read.value);
        }catch(error){
          if(cancelled)return;
          output.error(error);
          transport.abort(error);
          void reader.cancel(error).catch(()=>{});
        }finally{if(timer)clearTimeout(timer);}
      },
      cancel(reason){
        cancelled=true;
        transport.abort(reason);
        return reader.cancel(reason).catch(()=>{});
      },
    });
    return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
  };
}

/** Credentials belong to Mira's configured model resolver; Durable gets an
 * in-memory provider, not a second persisted credentials store. */
// Prefer the exact connection's advertised input modalities. For a model
// catalog ID, require agreement across Pi's exact matches; aliases and fuzzy
// name heuristics are not capability evidence. Unknown models are text only.
function supportsImage(resolved: ReturnType<typeof resolveConfiguredPiModel>["resolved"]) {
  const record=providerModelRepository.findByConnectionAndRemoteModelId(resolved.providerConnectionId,resolved.model);
  if(record?.rawPayloadJson){
    const raw=JSON.parse(record.rawPayloadJson);
    const modalities=raw?.input_modalities??raw?.architecture?.input_modalities;
    if(Array.isArray(modalities))return modalities.includes("image");
    if(typeof raw?.capabilities?.vision==="boolean")return raw.capabilities.vision;
    if(Array.isArray(raw?.capabilities))return raw.capabilities.includes("vision");
  }
  const matches=getBuiltinProviders().flatMap(provider=>getBuiltinModels(provider).filter(model=>model.id===resolved.model));
  return matches.length>0&&matches.every(model=>model.input.includes("image"));
}

const catalogModels=getBuiltinProviders().flatMap(provider=>getBuiltinModels(provider)) as Model<Api>[];
type ResolvedModel=ReturnType<typeof resolveConfiguredPiModel>["resolved"];
type ChatModel=Model<"openai-completions">;
const completionModels=catalogModels.filter((model):model is ChatModel=>model.api==="openai-completions");
const noEffort:ModelEffort={levels:[],defaultLevel:"off"};
const endpointKey=(url:string)=>url.replace(/\/+$/,"");

/** Use Pi's exact endpoint binding first. Generic OpenAI gateways advertise
 * the wire protocol, not their upstream: only common, identical native
 * effort values for the exact model ID are projected onto that protocol. */
function nativeEffortModel(resolved:ResolvedModel,baseUrl:string):Pick<ChatModel,"reasoning"|"thinkingLevelMap"|"compat">|undefined {
  const matches=completionModels.filter(m=>m.id===resolved.model);
  const exact=matches.find(m=>m.baseUrl&&endpointKey(m.baseUrl)===endpointKey(baseUrl));
  if(exact)return {reasoning:exact.reasoning,thinkingLevelMap:exact.thinkingLevelMap,compat:exact.compat};
  const record=providerModelRepository.findByConnectionAndRemoteModelId(resolved.providerConnectionId,resolved.model);
  const raw=record?.rawPayloadJson?JSON.parse(record.rawPayloadJson):undefined;
  if(!(Array.isArray(raw?.supported_endpoint_types)&&raw.supported_endpoint_types.includes("openai"))||!matches.length||
      matches.some(m=>!m.reasoning||m.compat?.supportsReasoningEffort===false))return undefined;
  const map:ThinkingLevelMap={};
  for(const level of AGENT_EFFORT_LEVELS){
    const values=matches.map(m=>getSupportedThinkingLevels(m).includes(level)?m.thinkingLevelMap?.[level]??(level==="off"?null:level):null);
    map[level]=values[0]!==null&&values.every(v=>v===values[0])?values[0]:null;
  }
  if(!AGENT_EFFORT_LEVELS.some(level=>level!=="off"&&map[level]!==null))return undefined;
  return {reasoning:true,thinkingLevelMap:map,compat:{thinkingFormat:"openai",supportsReasoningEffort:true}};
}
function modelEffort(model:ChatModel,params:Record<string,unknown>):ModelEffort {
  if(!model.reasoning||model.compat?.supportsReasoningEffort===false&&model.compat.thinkingFormat!=="string-thinking")return noEffort;
  const seen=new Set<string>();
  const levels=getSupportedThinkingLevels(model).filter(level=>{
    const wire=model.thinkingLevelMap?.[level]??level;
    if(seen.has(wire))return false;
    seen.add(wire);return true;
  });
  // Native AgentState defaults to off. Models requiring thinking use their
  // first supported native level rather than pretending Medium is universal.
  const configured=params.reasoning_effort;
  const defaultLevel=levels.find(level=>configured===level||configured===(model.thinkingLevelMap?.[level]??level))??
    (levels.includes("off")?"off":levels[0]??"off");
  return {levels:levels.length>1?levels:[],defaultLevel};
}

function bindDurableRole(role: "llm" | "agentTask", models: ReturnType<typeof createModels>, overrides?: Record<string, unknown>) {
  const binding = resolveConfiguredPiModel(role, overrides, true);
  const source = binding.model;
  if (!binding.bindingIdentity || source.api !== "openai-completions") {
    throw new Error("Durable candidate requires a configured OpenAI-compatible model role.");
  }
  // Preserve the existing chat adapter's supported sampling fields. Pi owns
  // the actual wire request and the provider-specific output token field.
  const resolved=binding.resolved;
  const isOllama=getProviderDefinition(resolved.providerCode).chatAdapter==="ollama";
  // Pi 1.8 has no Ollama-native /api/chat API. Its explicitly supported
  // OpenAI-compatible endpoint is not a fallback after a failed request.
  const think=binding.effectiveParams.think;
  if(isOllama&&(binding.effectiveParams.topK!==undefined||
    (think!==false&&think!==undefined&&think!=="low"&&think!=="medium"&&think!=="high")))
    throw Error("Durable Ollama OpenAI-compatible transport cannot preserve native think/topK parameters.");
  const baseUrl=normalizeOpenAICompatibleBaseUrl(resolveChatBaseUrl(resolved));
  const input:("text"|"image")[]=supportsImage(resolved)?["text","image"]:["text"];
  const native=nativeEffortModel(resolved,baseUrl);
  const {max_tokens: _maxTokens, reasoning_effort:_oldEffort, thinking:_oldThinking, ...samplingParams} = toOpenAICompatibleChatOptions(binding.effectiveParams);
  // Native reasoning settings own the request fields. Preserve the existing
  // explicit Ollama model mode where no native effort binding exists.
  // Ollama documents max_tokens and reasoning_effort on /v1/chat/completions;
  // boolean false requests "none" (models that cannot disable thinking retain
  // the provider-defined behavior). No unverified translation of true/topK.
  if(isOllama&&!native&&think!==undefined)samplingParams.reasoning_effort=think===false?"none":think;
  if(!native&&resolved.providerTemplateCode!=="openai-compatible-custom"&&typeof _oldThinking==="boolean")samplingParams.thinking=_oldThinking;
  const provider = "mira-" + role + "-" + createInvocationInputHash({
    binding: binding.bindingIdentity, samplingParams, baseUrl, input,...(native?{native}:{}),
  });
  const model: Model<"openai-completions"> = {
    id: source.id,
    name: source.name,
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: native?.reasoning??source.reasoning,
    ...(native?.thinkingLevelMap?{thinkingLevelMap:native.thinkingLevelMap}:{}),
    input,
    cost: source.cost,
    contextWindow: source.contextWindow,
    maxTokens: source.maxTokens,
    samplingParams,
  };
  const compat = source.compat;
  if (compat && "maxTokensField" in compat) {
    model.compat = {
      maxTokensField: compat.maxTokensField,
      ...("supportsStore" in compat ? { supportsStore: compat.supportsStore } : {}),
      ...("supportsStrictMode" in compat ? { supportsStrictMode: compat.supportsStrictMode } : {}),
      ...("supportsUsageInStreaming" in compat ? { supportsUsageInStreaming: compat.supportsUsageInStreaming } : {}),
    };
  }
  if(native?.compat)model.compat={...model.compat,...native.compat};
  if(isOllama)model.compat={...model.compat,maxTokensField:"max_tokens",supportsStore:false,supportsDeveloperRole:false};
  const nativeApi=openAICompletionsApi();
  // Preserve the existing OpenAI-compatible connection's network settings.
  // Native Ollama used its local transport without the global SOCKS setting.
  const providerFetch=isOllama?globalThis.fetch.bind(globalThis):createProxyAwareFetch({streamResponse:true,strictSettings:true});
  const api={
    ...nativeApi,
    stream:(...args:Parameters<typeof nativeApi.stream>)=>nativeApi.stream(args[0],args[1],{...args[2],fetch:withModelBodyIdleTimeout(providerFetch,args[2]?.timeoutMs)}),
    streamSimple:(...args:Parameters<typeof nativeApi.streamSimple>)=>nativeApi.streamSimple(args[0],args[1],{...args[2],fetch:withModelBodyIdleTimeout(providerFetch,args[2]?.timeoutMs)}),
  };
  models.setProvider(createProvider({
    id: provider,
    name: "Mira configured " + role,
    models: [model],
    api,
    auth: { apiKey: {
      name: "Mira configured " + role,
      async resolve({ signal }) {
        signal.throwIfAborted();
        return { auth: { apiKey: binding.apiKey.trim() || "not-needed" }, source: "Mira model configuration" };
      },
    } },
  }));
  return { models, model: { provider, modelId: model.id }, sourceModel: model, effort:modelEffort(model,binding.effectiveParams) };
}

export function resolveDurableMainModel(includeChild = false, mainOverrides?: Record<string, unknown>) {
  const models = createModels();
  const main = bindDurableRole("llm", models, mainOverrides);
  const child = includeChild ? bindDurableRole("agentTask", models) : undefined;
  return { ...main, childModel:child?.model, childEffort:child?.effort };
}

/** Admission preflight: validate the actual configured Main/Child
 * bindings and canonical current context without opening a Session or sending
 * a model request. Do not persist a new user turn on known unsupported input. */
export async function preflightConfiguredDurableChat(input:ConfiguredContextInput & {params?:Record<string,unknown>}){
  if(readSkillDirectiveFromRequestContext(input.requestContextMessages))throw Error("Stateful Skill Flow is not migrated.");
  const child = modelConfigRepository.findDefaultByType("agentTask");
  // Empty default records are deliberately unbound. A partially configured
  // or invalid explicit binding must fail validation, never substitute task.
  const durableChildEnabled = Boolean(child && (child.remoteModelId || child.providerConnectionId || child.providerCode));
  const binding=resolveDurableMainModel(durableChildEnabled,input.params);
  const messages=await prepareDurableImageMessages(input.messages,binding.sourceModel);
  projectDurableContext({...input,messages},binding.sourceModel);
  return {messages,durableChildEnabled,effortModels:{main:binding.effort,child:binding.childEffort}};
}

export function configuredMainEffort():ModelEffort {
  const config=modelConfigRepository.findDefaultByType("llm");
  if(!config?.remoteModelId||(!config.providerConnectionId&&!config.providerCode))return noEffort;
  try{return resolveDurableMainModel().effort;}catch{return noEffort;}
}

/** Not reachable from the default product runtime or an HTTP route. */
export function openConfiguredDurableMain(input: {
  storageRoot: string;
  owner: DurableCandidateOwner;
}) {
  return openDurableCandidate({ ...input, ...resolveDurableMainModel() });
}
