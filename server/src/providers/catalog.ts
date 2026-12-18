import type {
  ModelType,
  ProviderCode,
  ProviderTemplateCode,
} from "@/db/schema.js";
import {
  PROVIDER_CODE_VALUES,
  PROVIDER_TEMPLATE_CODE_VALUES,
} from "@/providers/codes.js";

export const CLOUDFLARE_ACCOUNT_BASE_URL_GUIDE =
  "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai";

export type ProviderSyncAdapter =
  | "ollama"
  | "openai-compatible"
  | "cloudflare";
export interface ProviderCapabilitySummary {
  syncAdapter: ProviderSyncAdapter;

  supportsRoles: ModelType[];
}

export interface ProviderDefinition {
  code: ProviderTemplateCode;
  displayName: string;
  defaultBaseUrl: string;
  syncAdapter: ProviderSyncAdapter;

  supportedRoles?: ModelType[];
  callableModelIdPrefix?: string;
}

export const PROVIDER_CODE_ENUM = PROVIDER_CODE_VALUES;
export const PROVIDER_TEMPLATE_CODE_ENUM = PROVIDER_TEMPLATE_CODE_VALUES;

export const PROVIDER_DEFINITIONS = {
  ollama: {
    code: "ollama",
    displayName: "Ollama",
    defaultBaseUrl: "http://localhost:11434",
    syncAdapter: "ollama",

  },
  lmstudio: {
    code: "lmstudio",
    displayName: "LM Studio",
    defaultBaseUrl: "http://127.0.0.1:1234/v1",
    syncAdapter: "openai-compatible",

  },
  openai: {
    code: "openai",
    displayName: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    syncAdapter: "openai-compatible",

  },
  google: {
    code: "google",
    displayName: "Google Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    syncAdapter: "openai-compatible",

  },
  cloudflare: {
    code: "cloudflare",
    displayName: "Cloudflare",
    defaultBaseUrl:
      "https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1",
    syncAdapter: "cloudflare",

    callableModelIdPrefix: "@cf/",
  },
  volcengine: {
    code: "volcengine",
    displayName: "火山引擎",
    defaultBaseUrl: "http://localhost:9997",
    syncAdapter: "openai-compatible",

  },
  "volcengine-code-plan": {
    code: "volcengine-code-plan",
    displayName: "火山引擎 Code Plan",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
    syncAdapter: "openai-compatible",

    supportedRoles: [],
  },
  "volcengine-agent-plan": {
    code: "volcengine-agent-plan",
    displayName: "火山引擎 Agent Plan",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3",
    syncAdapter: "openai-compatible",

    supportedRoles: [],
  },
  "openai-compatible-custom": {
    code: "openai-compatible-custom",
    displayName: "Custom OpenAI-Compatible",
    defaultBaseUrl: "https://api.example.com/v1",
    syncAdapter: "openai-compatible",

  },
} satisfies Record<ProviderTemplateCode, ProviderDefinition>;

export const DEFAULT_PROVIDER_CONNECTIONS = [
  ...PROVIDER_CODE_ENUM.map((code) => ({
    id: code,
    templateCode: code,
    providerCode: code,
    displayName: PROVIDER_DEFINITIONS[code].displayName,
    baseUrl: PROVIDER_DEFINITIONS[code].defaultBaseUrl,
  })),
] as Array<{
  id: string;
  templateCode: ProviderTemplateCode;
  providerCode: ProviderCode;
  displayName: string;
  baseUrl: string;
}>;

export const providerCodeSchema = {
  type: "string",
  enum: PROVIDER_CODE_ENUM,
} as const;

export const proxyProviderEnum = ["default", ...PROVIDER_CODE_ENUM] as const;

export const proxyProviderSchema = {
  type: "string",
  enum: proxyProviderEnum,
} as const;

export const getProviderDefinition = (
  providerCode: ProviderCode,
): ProviderDefinition => PROVIDER_DEFINITIONS[providerCode];

export const getProviderTemplateDefinition = (
  templateCode: ProviderTemplateCode,
): ProviderDefinition => PROVIDER_DEFINITIONS[templateCode];

export const getProviderDisplayName = (providerCode: ProviderCode) =>
  getProviderDefinition(providerCode).displayName;

export const getProviderDefaultBaseUrl = (providerCode: ProviderCode) =>
  getProviderDefinition(providerCode).defaultBaseUrl;

export const getProviderCapabilities = (
  providerCode: ProviderTemplateCode,
): ProviderCapabilitySummary => {
  const definition = getProviderTemplateDefinition(providerCode);
  const supportsRoles: ModelType[] = definition.supportedRoles
    ? [...definition.supportedRoles]
    : ["voice"];

  return {
    syncAdapter: definition.syncAdapter,

    supportsRoles,
  };
};

export const supportsRoleForProvider = (
  providerCode: ProviderTemplateCode,
  roleType: ModelType,
) => getProviderCapabilities(providerCode).supportsRoles.includes(roleType);

export const requiresCallableModelId = (providerCode: ProviderCode) =>
  Boolean(getProviderDefinition(providerCode).callableModelIdPrefix);

export const isCallableModelId = (
  providerCode: ProviderCode,
  modelId: string,
) => {
  const prefix = getProviderDefinition(providerCode).callableModelIdPrefix;
  return prefix ? modelId.startsWith(prefix) : true;
};
