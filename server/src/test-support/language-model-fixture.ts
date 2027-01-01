import { randomBytes } from "node:crypto";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";

export function fixtureLanguageModelProvider(userId: number, endpoint: string, ids: string[], protocol: LanguageModelProtocol = "openai-completions", apiKey = "fixture-only") {
  process.env.LANGUAGE_MODEL_SETTINGS_SECRET ??= randomBytes(32).toString("hex");
  return languageModelProviders.create(userId, { name:"Isolated fixture", endpoint, protocol, apiKey, models:ids.map(id=>({id,name:id})) });
}
export function fixtureMainModel(userId:number, endpoint:string, id:string, protocol:LanguageModelProtocol="openai-completions", apiKey="fixture-only") {
  const provider=fixtureLanguageModelProvider(userId,endpoint,[id],protocol,apiKey);
  agentLanguageModelBindings.set(userId,"main",{binding:{providerId:provider.id,modelId:id}});
  return provider;
}
