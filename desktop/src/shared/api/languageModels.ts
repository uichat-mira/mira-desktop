import { get, post, put, del } from "@/shared/lib/request";
import type { EffectiveModel, LanguageModelProvider, LanguageModelProviderInput, LanguageModelEntry, LanguageModelProtocol, LanguageModelTestResult, AgentLanguageModelRole, AgentLanguageModelBinding, AgentLanguageModelBindings } from "@ui-chat-mira/core/language-models";

const changed = <T,>(result:T):T => {window.dispatchEvent(new Event("role-model-config-changed"));return result;};
const path = "/language-models/providers";
export const resolveCatalog = ({endpoint,protocol,models}: Pick<LanguageModelProviderInput,"endpoint"|"protocol"|"models">) =>
  post<Record<string,EffectiveModel | null>>("/language-models/resolve", {endpoint,protocol,models});
export const listPiTemplates = () => get<Record<LanguageModelProtocol, string[]>>("/language-models/templates");
export const testModelVision = (id: string, modelId: string) => post<LanguageModelTestResult>(`${path}/${encodeURIComponent(id)}/test-vision`, { modelId });
export const listLanguageModelProviders = (signal?: AbortSignal) =>
  get<LanguageModelProvider[]>(path + "?resolved=1", { signal });
export const createLanguageModelProvider = (input: LanguageModelProviderInput) => post<LanguageModelProvider>(path, input).then(changed);
export const updateLanguageModelProvider = (id: string, input: LanguageModelProviderInput) => put<LanguageModelProvider>(`${path}/${encodeURIComponent(id)}`, input).then(changed);
export const deleteLanguageModelProvider = (id: string) => del<{ deleted: boolean }>(`${path}/${encodeURIComponent(id)}`).then(changed);

export const discoverLanguageModelProviders = (id: string) => post<LanguageModelEntry[]>(`${path}/${encodeURIComponent(id)}/discover`);
export const testLanguageModelProvider = (id: string, modelId: string) => post<LanguageModelTestResult>(`${path}/${encodeURIComponent(id)}/test`, { modelId });

export const getAgentLanguageModelBindings = (signal?: AbortSignal) =>
  get<AgentLanguageModelBindings>("/language-models/bindings", { signal });
export const setAgentLanguageModelBinding = (role: AgentLanguageModelRole, binding: AgentLanguageModelBinding | null) => put<AgentLanguageModelBinding | null>(`/language-models/bindings/${role}`, { binding }).then(changed);
