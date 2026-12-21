import { trimEdges } from "@/utils/trim-edges.js";
import type { Api, Model } from "pi-ai-durable";
import { getBuiltinModels, getBuiltinProviders } from "pi-ai-durable/providers/all";
import { workersAiAccount, type LanguageModelEntry, type LanguageModelProviderInput, type LanguageModelProtocol } from "@ui-chat-mira/core/language-models";

const catalog = getBuiltinProviders().flatMap(provider => getBuiltinModels(provider)) as Model<Api>[];
const endpointKey = (url: string) => trimEdges(url, "/", true);
const templateKey = (m: Model<Api>) => m.provider + "/" + m.id;
export function findTemplate(key: string, protocol: LanguageModelProtocol) {
  return catalog.find(m => m.api === protocol && templateKey(m) === key);
}

export function listTemplates(protocol: LanguageModelProtocol) {
  return catalog.filter(m => m.api === protocol).map(templateKey).sort();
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
  const input = entry.input ?? template?.input ?? discovered?.input ?? exact?.input ?? consensus(m => m.input, idMatches) ?? ["text"] as ("text" | "image")[];
  const contextWindow = entry.contextWindow ?? template?.contextWindow ?? discovered?.contextWindow ?? exact?.contextWindow ?? consensus(m => m.contextWindow, idMatches);
  const maxTokens = entry.maxTokens ?? template?.maxTokens ?? discovered?.maxTokens ?? exact?.maxTokens ?? consensus(m => m.maxTokens, idMatches);
  // Non-exact endpoints may use different effort wire semantics. Require
  // consensus across Pi's same-protocol catalog entries before exposing it.
  const native = template ?? exact ?? (consensus(m => ({ reasoning: m.reasoning, thinkingLevelMap: m.thinkingLevelMap, compat: m.compat })) ? matches[0] : undefined);
  const reasoning = entry.reasoning ?? template?.reasoning ?? discovered?.reasoning ?? native?.reasoning ?? false;
  return {
    input, contextWindow, maxTokens,
    options: {
      reasoning,
      ...(reasoning && native?.thinkingLevelMap ? { thinkingLevelMap: native.thinkingLevelMap } : {}),
      ...(native?.compat ? { compat: native.compat as Model<LanguageModelProtocol>["compat"] } : {}),
    },
  };
}
