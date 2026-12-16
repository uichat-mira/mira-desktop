import { isNonLanguageModelType, type NonLanguageModelType } from "@/constants/domain";
import {
  modelConfigRepository,
  modelParamTemplateRepository,
  providerConnectionRepository,
} from "@/db/repositories";
import type { ModelConfig, ModelParamTemplate, ModelType, ProviderCode } from "@/db/schema";

const sanitizeParams = (params: Record<string, unknown>): Record<string, unknown> =>
  typeof params.enabled === "boolean" ? { enabled: params.enabled } : {};

export interface ModelConfigResponse {
  id: string;
  type: ModelType;
  name: string;
  providerCode: string | null;
  providerConnectionId: string | null;
  providerConnectionDisplayName: string | null;
  providerTemplateCode: string | null;
  remoteModelId: string | null;
  params: Record<string, unknown>;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ParamTemplateResponse {
  key: string;
  label: string;
  type: "number" | "select" | "boolean";
  step?: number;
  options?: { value: string; label: string }[];
  defaultValue: number | string | boolean;
}

const toModelConfigResponse = (row: ModelConfig): ModelConfigResponse => {
  const connection = row.providerConnectionId
    ? providerConnectionRepository.findById(row.providerConnectionId)
    : null;

  return {
    id: row.id,
    type: row.type,
    name: row.name,
    providerCode: row.providerCode ?? row.providerConnectionId ?? null,
    providerConnectionId: row.providerConnectionId ?? null,
    providerConnectionDisplayName: connection?.displayName ?? null,
    providerTemplateCode: connection?.templateCode ?? null,
    remoteModelId: row.remoteModelId ?? null,
    params: sanitizeParams(JSON.parse(row.params)),
    isDefault: row.isDefault,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

const toParamTemplateResponse = (
  row: ModelParamTemplate,
): ParamTemplateResponse => ({
  key: row.paramKey,
  label: row.paramLabel,
  type: row.paramType,
  step: row.step ?? undefined,
  options: row.options ? JSON.parse(row.options) : undefined,
  defaultValue: JSON.parse(row.defaultValue),
});

export const modelConfigService = {
  getDefaultConfig(type: ModelType): ModelConfigResponse | null {
    if (!isNonLanguageModelType(type)) throw Error("Model role retired");
    const config = modelConfigRepository.findDefaultByType(type);
    return config ? toModelConfigResponse(config) : null;
  },

  getAllDefaultConfigs(): ModelConfigResponse[] {
    return modelConfigRepository.findAllDefaults().filter(row=>isNonLanguageModelType(row.type)).map(toModelConfigResponse);
  },

  updateDefaultConfig(
    type: ModelType,
    data: {
      name?: string;
      params?: Record<string, unknown>;
      providerCode?: ProviderCode | null;
      providerConnectionId?: string | null;
      remoteModelId?: string | null;
    },
  ): ModelConfigResponse | null {
    if (!isNonLanguageModelType(type)) throw Error("Model role retired");
    const current = modelConfigRepository.findDefaultByType(type);
    if (!current) {
      return null;
    }

    const mergedParams = sanitizeParams(
      data.params
        ? {
            ...JSON.parse(current.params),
            ...data.params,
          }
        : JSON.parse(current.params),
    );

    const updated = modelConfigRepository.updateDefault(type, {
      name: data.name ?? current.name,
      params: JSON.stringify(mergedParams),
      providerCode:
        data.providerCode !== undefined ? data.providerCode : current.providerCode,
      providerConnectionId:
        data.providerConnectionId !== undefined
          ? data.providerConnectionId
          : current.providerConnectionId,
      remoteModelId:
        data.remoteModelId !== undefined
          ? data.remoteModelId
          : current.remoteModelId,
    });

    return updated ? toModelConfigResponse(updated) : null;
  },

  getParamTemplates(
    type?: ModelType,
  ): Record<NonLanguageModelType, ParamTemplateResponse[]> {
    if(type&&!isNonLanguageModelType(type))throw Error("Model role retired");
    const rows = type
      ? modelParamTemplateRepository.findByModelType(type)
      : modelParamTemplateRepository.findAll();

    const result: Record<NonLanguageModelType, ParamTemplateResponse[]> = {
      imageGeneration: [], voice: [],
    };
    for (const row of rows) {
      if (isNonLanguageModelType(row.modelType)) result[row.modelType].push(toParamTemplateResponse(row));
    }

    return result;
  },
};
