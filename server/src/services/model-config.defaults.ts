import type { NonLanguageModelType } from "@/constants/domain";
import type { ParamType, ProviderCode } from "@/db/schema";

export { DEFAULT_PROVIDER_CONNECTIONS } from "@/providers/catalog.js";

export interface DefaultRoleConfig {
  type: NonLanguageModelType;
  name: string;
  providerCode: ProviderCode | null;
  remoteModelId: string | null;
  params: Record<string, unknown>;
}

export interface ParamTemplateSeed {
  model_type: NonLanguageModelType;
  param_key: string;
  param_label: string;
  param_type: ParamType;
  step: number | null;
  options: Array<{ value: string; label: string }> | null;
  default_value: number | string | boolean;
}

export const DEFAULT_IMAGE_GENERATION_PARAMS = {
  enabled: true,
} as const;

export const DEFAULT_VOICE_PARAMS = {
  enabled: true,
} as const;

export const DEFAULT_ROLE_CONFIGS: DefaultRoleConfig[] = [
  {
    type: "imageGeneration",
    name: "",
    providerCode: null,
    remoteModelId: null,
    params: { ...DEFAULT_IMAGE_GENERATION_PARAMS },
  },
  {
    type: "voice",
    name: "",
    providerCode: null,
    remoteModelId: null,
    params: { ...DEFAULT_VOICE_PARAMS },
  },
];

export const PARAM_TEMPLATES: ParamTemplateSeed[] = [
  {
    model_type: "imageGeneration",
    param_key: "enabled",
    param_label: "Enabled",
    param_type: "boolean",
    step: null,
    options: null,
    default_value: true,
  },
  {
    model_type: "voice",
    param_key: "enabled",
    param_label: "Enabled",
    param_type: "boolean",
    step: null,
    options: null,
    default_value: true,
  },
];

export const buildDefaultParams = (type: NonLanguageModelType) => {
  const config = DEFAULT_ROLE_CONFIGS.find((item) => item.type === type);
  return { ...(config?.params ?? {}) };
};
