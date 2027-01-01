import { trimEdges } from "@/utils/trim-edges.js";
import type { ModelEffort } from "@ui-chat-mira/core/agent-effort";
import type { EffectiveModel, CapabilitySource } from "@ui-chat-mira/core/language-models";
import { getSupportedThinkingLevels, type Api, type Model } from "pi-ai-durable";
import { getBuiltinModels, getBuiltinProviders } from "pi-ai-durable/providers/all";
import { workersAiAccount, type LanguageModelEntry, type LanguageModelProviderInput, type LanguageModelProtocol } from "@ui-chat-mira/core/language-models";

const noEffort: ModelEffort = { levels: [], defaultLevel: "off" };
export function mainModelEffort(model: Model<Api>): ModelEffort {
  if (!model.reasoning) return noEffort;
  const levels = getSupportedThinkingLevels(model);
  const unique = levels.filter((level, index) => levels.findIndex(other => (model.thinkingLevelMap?.[other] ?? other) === (model.thinkingLevelMap?.[level] ?? level)) === index);
  return { levels: unique.length > 1 ? unique : [], defaultLevel: unique.includes("off") ? "off" : unique[0] ?? "off" };
}

const catalog = getBuiltinProviders().flatMap(provider => getBuiltinModels(provider)) as Model<Api>[];
const endpointKey = (url: string) => trimEdges(url, "/", true);
const templateKey = (m: Model<Api>) => m.provider + "/" + m.id;
export function findTemplate(key: string, protocol: LanguageModelProtocol) {
  return catalog.find(m => m.api === protocol && templateKey(m) === key);
}

export function listTemplates(protocol: LanguageModelProtocol) {
  return catalog.filter(m => m.api === protocol).map(templateKey).sort((a, b) => a.localeCompare(b));
}

/** Only an explicit template can borrow wire parameters across model IDs.
 * Never inherit the template's endpoint, headers or authentication. */
export function modelMetadata(entry: LanguageModelEntry, {protocol, endpoint}: Pick<LanguageModelProviderInput, "protocol" | "endpoint">) {
  const {id, discovered, piTemplate} = entry;
  const template = piTemplate ? findTemplate(piTemplate, protocol) : undefined;
  if (piTemplate && !template) throw Error("Pi model template unavailable for this protocol. Select a new template in Settings.");
  const idMatches = catalog.filter(model => model.id === id);
  const matches = idMatches.filter(model => model.api === protocol);
  const exact = workersAiAccount({ protocol, endpoint })
    ? matches.find(model => model.provider === "cloudflare-workers-ai")
    : matches.find(model => endpointKey(model.baseUrl) === endpointKey(endpoint));
  const consensus = <T,>(read: (m: Model<Api>) => T, candidates = matches): T | undefined => {
    if (!candidates.length) return undefined;
    const value = read(candidates[0]);
    return candidates.every(model => JSON.stringify(read(model)) === JSON.stringify(value)) ? value : undefined;
  };
  const sources = {} as EffectiveModel["sources"];
  function resolve<T>(key: keyof EffectiveModel["sources"], manual: T | undefined, preset: T | undefined, advertised: T | undefined, builtin: T | undefined) {
    const origin: CapabilitySource = manual !== undefined ? "manual" : preset !== undefined ? "template" :
      advertised !== undefined ? "discovered" : builtin !== undefined ? "catalog" : "unknown";
    sources[key] = origin;
    return manual ?? preset ?? advertised ?? builtin;
  }
  const input = resolve<Model<Api>["input"]>("input",entry.input,template?.input,discovered?.input,exact?.input ?? consensus(m=>m.input,idMatches)) ?? ["text"];
  const contextWindow = resolve("contextWindow",entry.contextWindow,template?.contextWindow,discovered?.contextWindow,exact?.contextWindow ?? consensus(m=>m.contextWindow,idMatches));
  const maxTokens = resolve("maxTokens",entry.maxTokens,template?.maxTokens,discovered?.maxTokens,exact?.maxTokens ?? consensus(m=>m.maxTokens,idMatches));
  // Non-exact endpoints may use different effort wire semantics. Require
  // consensus across Pi's same-protocol catalog entries before exposing it.
  const native = template ?? exact ?? (consensus(m => ({ reasoning: m.reasoning, thinkingLevelMap: m.thinkingLevelMap, compat: m.compat })) ? matches[0] : undefined);
  const reasoning = resolve("reasoning",entry.reasoning,template?.reasoning,discovered?.reasoning,native?.reasoning) ?? false;
  // When Off is enabled Pi owns its wire encoding. Never invent an "off" effort string.
  const thinkingLevelMap = entry.thinkingLevelMap
    ? {...entry.thinkingLevelMap, off:entry.thinkingLevelMap.off === null ? null : native?.thinkingLevelMap?.off ?? undefined}
    : native?.thinkingLevelMap;
  return {
    input, contextWindow, maxTokens, sources,
    options: {
      reasoning,
      ...(reasoning && thinkingLevelMap ? { thinkingLevelMap } : {}),
      ...(native?.compat ? { compat: native.compat as Model<LanguageModelProtocol>["compat"] } : {}),
    },
  };
}

export function resolveCatalog(provider: Pick<LanguageModelProviderInput,"endpoint"|"protocol"|"models">): Record<string,EffectiveModel | null> {
  return Object.fromEntries(provider.models.map(entry => {
    // A removed template must not make the settings needed to repair it unreachable.
    if (entry.piTemplate && !findTemplate(entry.piTemplate,provider.protocol)) return [entry.id,null];
    const {input,contextWindow,maxTokens,options,sources} = modelMetadata(entry,provider);
    const effort = mainModelEffort({
      id:entry.id, name:entry.name, provider:"preview", baseUrl:provider.endpoint, api:provider.protocol,
      contextWindow:contextWindow ?? 0, maxTokens:maxTokens ?? 0, input, ...options,
      cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
    });
    return [entry.id,{
      vision:input.includes("image"), reasoning:options.reasoning, contextWindow,maxTokens,sources,
      levels:effort.levels.length ? effort.levels : options.reasoning ? [effort.defaultLevel] : [],
      thinkingLevelMap:options.thinkingLevelMap,
    } satisfies EffectiveModel];
  }));
}
