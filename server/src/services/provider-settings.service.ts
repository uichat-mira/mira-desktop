import {
  modelConfigRepository,
  providerConnectionRepository,
  providerModelRepository,
} from "@/db/repositories";
import { getSqlite } from "@/db/index.js";
import type {
  ModelType,
  ProviderCode,
  ProviderConnection,
  ProviderModel,
  ProviderStatus,
  ProviderTemplateCode,
} from "@/db/schema";
import {
  DEFAULT_PROVIDER_CONNECTIONS,
  buildDefaultParams,
} from "@/services/model-config.defaults.js";
import {
  getProviderCapabilities,
  getProviderTemplateDefinition,
  PROVIDER_CODE_ENUM,
  supportsRoleForProvider,
} from "@/providers/catalog.js";
import { listCloudflareModels } from "@/services/cloudflare-provider.js";
import { listOpenAICompatibleModels } from "@/services/openai-compatible-provider.js";
import { decryptSecret, encryptSecret } from "@/utils/crypto.js";
import {
  FAILED_UPDATE_PROVIDER_STATUS_MESSAGE,
  PROVIDER_CONNECTION_NOT_FOUND_MESSAGE,
  PROVIDER_MODEL_NOT_FOUND_MESSAGE,
  getErrorMessage,
} from "@/utils/errors.js";
import { fetchJsonWithTimeout } from "@/utils/http.js";
import { nowIso } from "@/utils/time.js";
import { NON_LANGUAGE_MODEL_TYPES, isNonLanguageModelType, type NonLanguageModelType } from "@/constants/domain.js";
import { PROVIDER_TEMPLATE_CODE_VALUES } from "@/providers/codes.js";
import { z } from "zod";

const MODEL_SETTINGS_BACKUP_FORMAT = "uichat-mira-model-settings" as const;
const MODEL_SETTINGS_BACKUP_VERSION = 1 as const;

const modelSettingsBackupSchema = z
  .object({
    format: z.literal(MODEL_SETTINGS_BACKUP_FORMAT),
    version: z.literal(MODEL_SETTINGS_BACKUP_VERSION),
    exportedAt: z.string().datetime(),
    connections: z.array(
      z.object({
        id: z.string().trim().min(1),
        templateCode: z.enum(PROVIDER_TEMPLATE_CODE_VALUES),
        providerCode: z.enum(PROVIDER_CODE_ENUM).nullable(),
        displayName: z.string().trim().min(1),
        baseUrl: z.string().trim().min(1),
        apiKey: z.string(),
      }),
    ),
    assignments: z.array(
      z.object({
        type: z.enum(NON_LANGUAGE_MODEL_TYPES),
        name: z.string(),
        providerConnectionId: z.string().trim().min(1).nullable(),
        remoteModelId: z.string().trim().min(1).nullable(),
        params: z.record(z.unknown()),
      }),
    ),
  })
  .strict();

export type ModelSettingsBackup = z.infer<typeof modelSettingsBackupSchema>;

export interface ProviderSummaryResponse {
  id: string;
  code: string;
  templateCode: ProviderTemplateCode;
  providerCode: ProviderCode | null;
  displayName: string;
  baseUrl: string;
  hasApiKey: boolean;
  status: ProviderStatus;
  lastError: string | null;
  lastSyncedAt: string | null;
  assignedRoles: NonLanguageModelType[];
  isSystem: boolean;
  capabilities: ReturnType<typeof getProviderCapabilities>;
}

export interface ProviderDetailResponse {
  provider: {
    id: string;
    code: string;
    templateCode: ProviderTemplateCode;
    providerCode: ProviderCode | null;
    displayName: string;
    baseUrl: string;
    apiKey: string;
    hasApiKey: boolean;
    status: ProviderStatus;
    lastError: string | null;
    lastSyncedAt: string | null;
    isSystem: boolean;
    capabilities: ReturnType<typeof getProviderCapabilities>;
  };
  models: Array<{
    id: string;
    name: string;
  }>;
  assignments: Record<
    NonLanguageModelType,
    {
      providerCode: string;
      providerConnectionId: string;
      providerTemplateCode: ProviderTemplateCode | null;
      remoteModelId: string;
      modelName: string;
    } | null
  >;
}

export interface ProviderTemplateSummaryResponse {
  code: ProviderTemplateCode;
  displayName: string;
  defaultBaseUrl: string;
  capabilities: ReturnType<typeof getProviderCapabilities>;
  isCustomTemplate: boolean;
}

export interface SyncModelsResponse {
  provider: ProviderSummaryResponse;
  models: Array<{ id: string; name: string }>;
}

const providerDefaults = Object.fromEntries(
  DEFAULT_PROVIDER_CONNECTIONS.map((item) => [item.id, item]),
) as Record<string, (typeof DEFAULT_PROVIDER_CONNECTIONS)[number]>;

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");

const isBuiltinProviderCode = (value: string): value is ProviderCode =>
  (PROVIDER_CODE_ENUM as readonly string[]).includes(value);

const resolveProviderReference = (connection: ProviderConnection) =>
  connection.providerCode ?? connection.id;

const ensureBuiltinProviderConnection = (providerCode: ProviderCode) => {
  const existing = providerConnectionRepository.findByCode(providerCode);
  if (existing) {
    return existing;
  }

  const fallback = providerDefaults[providerCode];
  if (!fallback) {
    return undefined;
  }

  return providerConnectionRepository.upsertSystemConnection({
    id: fallback.id,
    templateCode: fallback.templateCode,
    providerCode: fallback.providerCode,
    displayName: fallback.displayName,
    baseUrl: fallback.baseUrl,
    apiKeyEncrypted: null,
    isSystem: true,
    isEnabled: true,
    status: "idle",
    lastError: null,
    lastSyncedAt: null,
  });
};

const resolveConnectionByIdOrCode = (providerId: string) => {
  const byId = providerConnectionRepository.findById(providerId);
  if (byId) {
    return byId;
  }

  if (isBuiltinProviderCode(providerId)) {
    return ensureBuiltinProviderConnection(providerId);
  }

  return undefined;
};

const listProviderModels = async (
  templateCode: ProviderTemplateCode,
  baseUrl: string,
  apiKey: string,
) => {
  const definition = getProviderTemplateDefinition(templateCode);

  if (definition.syncAdapter === "ollama") {
    const url = `${trimTrailingSlash(baseUrl)}/api/tags`;
    const result = await fetchJsonWithTimeout<{ models?: Array<{ name: string }> }>(
      url,
    );

    return (result.models ?? []).map((model) => ({
      id: model.name,
      name: model.name,
      raw: model,
    }));
  }

  if (definition.syncAdapter === "cloudflare") {
    return listCloudflareModels(baseUrl, apiKey);
  }

  return listOpenAICompatibleModels(baseUrl, apiKey);
};

const toProviderSummary = (
  connection: ProviderConnection,
  assignedRoles: NonLanguageModelType[],
): ProviderSummaryResponse => ({
  id: connection.id,
  code: connection.id,
  templateCode: connection.templateCode,
  providerCode: connection.providerCode ?? null,
  displayName: connection.displayName,
  baseUrl: connection.baseUrl,
  hasApiKey: Boolean(connection.apiKeyEncrypted),
  status: connection.status,
  lastError: connection.lastError ?? null,
  lastSyncedAt: connection.lastSyncedAt ?? null,
  assignedRoles,
  isSystem: connection.isSystem,
  capabilities: getProviderCapabilities(connection.templateCode),
});

const getAssignments = () => {
  const defaults = modelConfigRepository.findAllDefaults();

  return {
    imageGeneration:
      defaults.find(
        (config) => config.type === "imageGeneration" && config.remoteModelId,
      ) ?? null,
    voice:
      defaults.find((config) => config.type === "voice" && config.remoteModelId) ??
      null,
  };
};

const toRoleAssignment = (
  roleConfig: ReturnType<typeof getAssignments>[NonLanguageModelType],
  targetConnection: ProviderConnection,
) => {
  if (!roleConfig?.remoteModelId || !roleConfig.providerConnectionId) {
    return null;
  }

  if (roleConfig.providerConnectionId !== targetConnection.id) {
    return null;
  }

  return {
    providerCode: resolveProviderReference(targetConnection),
    providerConnectionId: targetConnection.id,
    providerTemplateCode: targetConnection.templateCode,
    remoteModelId: roleConfig.remoteModelId,
    modelName: roleConfig.name,
  };
};

const requireConnection = (providerId: string) => {
  const connection = resolveConnectionByIdOrCode(providerId);
  if (!connection) {
    throw new Error(PROVIDER_CONNECTION_NOT_FOUND_MESSAGE);
  }

  return connection;
};

const clearDefaultRoleBindingsForConnection = (providerConnectionId: string) => {
  const defaults = modelConfigRepository.findAllDefaults();

  defaults
    .filter((config): config is typeof config & {type:NonLanguageModelType} => isNonLanguageModelType(config.type) && config.providerConnectionId === providerConnectionId)
    .forEach((config) => {
      modelConfigRepository.upsertDefault({
        type: config.type,
        name: "",
        providerCode: null,
        providerConnectionId: null,
        remoteModelId: null,
        params: JSON.stringify(buildDefaultParams(config.type)),
      });
    });
};

export const providerSettingsService = {
  exportModelSettings(): ModelSettingsBackup {
    return {
      format: MODEL_SETTINGS_BACKUP_FORMAT,
      version: MODEL_SETTINGS_BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      connections: providerConnectionRepository.findAll().map((connection) => ({
        id: connection.id,
        templateCode: connection.templateCode,
        providerCode: connection.providerCode ?? null,
        displayName: connection.displayName,
        baseUrl: connection.baseUrl,
        apiKey: decryptSecret(connection.apiKeyEncrypted),
      })),
      assignments: modelConfigRepository.findAllDefaults().filter((config):config is typeof config & {type:NonLanguageModelType}=>isNonLanguageModelType(config.type)).map((config) => ({
        type: config.type,
        name: config.name,
        providerConnectionId: config.providerConnectionId ?? null,
        remoteModelId: config.remoteModelId ?? null,
        params: JSON.parse(config.params) as Record<string, unknown>,
      })),
    };
  },

  importModelSettings(input: unknown) {
    const backup = modelSettingsBackupSchema.parse(input);
    const connectionIds = new Set<string>();
    const assignmentTypes = new Set<ModelType>();

    for (const connection of backup.connections) {
      if (connectionIds.has(connection.id)) {
        throw new Error(`Duplicate provider connection id: ${connection.id}`);
      }
      if (
        connection.providerCode === null &&
        connection.templateCode !== "openai-compatible-custom"
      ) {
        throw new Error(
          `Custom connection ${connection.id} must use the openai-compatible-custom template.`,
        );
      }
      connectionIds.add(connection.id);
    }

    for (const assignment of backup.assignments) {
      if (assignmentTypes.has(assignment.type)) {
        throw new Error(`Duplicate model role: ${assignment.type}`);
      }
      if (
        (assignment.providerConnectionId === null) !==
        (assignment.remoteModelId === null)
      ) {
        throw new Error(
          `Model role ${assignment.type} must include both a provider connection and remote model, or neither.`,
        );
      }
      if (
        assignment.providerConnectionId &&
        !connectionIds.has(assignment.providerConnectionId)
      ) {
        throw new Error(
          `Model role ${assignment.type} references a provider connection that is not in the backup.`,
        );
      }
      assignmentTypes.add(assignment.type);
    }

    const transaction = getSqlite().transaction(() => {
      for (const connection of backup.connections) {
        const existing = providerConnectionRepository.findById(connection.id);
        if (
          existing &&
          (existing.templateCode !== connection.templateCode ||
            (existing.providerCode ?? null) !== connection.providerCode)
        ) {
          throw new Error(
            `Provider connection ${connection.id} conflicts with the current installation.`,
          );
        }

        const values = {
          templateCode: connection.templateCode,
          providerCode: connection.providerCode,
          displayName: connection.displayName,
          baseUrl: connection.baseUrl,
          apiKeyEncrypted: encryptSecret(connection.apiKey),
          isSystem: connection.providerCode !== null,
          isEnabled: true,
          status: "idle" as const,
          lastError: null,
          lastSyncedAt: null,
        };

        if (existing) {
          providerConnectionRepository.update(connection.id, values);
        } else {
          providerConnectionRepository.create({ id: connection.id, ...values });
        }
      }

      for (const assignment of backup.assignments) {
        const connection = assignment.providerConnectionId
          ? providerConnectionRepository.findById(assignment.providerConnectionId)
          : undefined;

        if (connection && !supportsRoleForProvider(connection.templateCode, assignment.type)) {
          throw new Error(
            `Provider ${connection.displayName} no longer supports the ${assignment.type} role.`,
          );
        }

        modelConfigRepository.upsertDefault({
          type: assignment.type,
          name: assignment.name,
          providerCode: connection?.providerCode ?? null,
          providerConnectionId: connection?.id ?? null,
          remoteModelId: assignment.remoteModelId,
          params: JSON.stringify(assignment.params),
        });
      }
    });

    transaction();

    return {
      connectionCount: backup.connections.length,
      assignmentCount: backup.assignments.length,
    };
  },

  listProviderTemplates(): ProviderTemplateSummaryResponse[] {
    const templateCodes: ProviderTemplateCode[] = [
      "ollama",
      "lmstudio",
      "openai",
      "google",
      "cloudflare",
      "volcengine",
      "openai-compatible-custom",
    ];

    return templateCodes.map((templateCode) => {
      const definition = getProviderTemplateDefinition(templateCode);
      return {
        code: templateCode,
        displayName: definition.displayName,
        defaultBaseUrl: definition.defaultBaseUrl,
        capabilities: getProviderCapabilities(templateCode),
        isCustomTemplate: templateCode === "openai-compatible-custom",
      };
    });
  },

  getProviderSummaries(): ProviderSummaryResponse[] {
    const connections = providerConnectionRepository.findAll();
    const assignments = getAssignments();

    return connections.filter(connection=>getProviderCapabilities(connection.templateCode).supportsRoles.length>0).map((connection) => {
      const assignedRoles = (Object.entries(assignments) as Array<
        [NonLanguageModelType, typeof assignments.imageGeneration]
      >)
        .filter(([, value]) => value?.providerConnectionId === connection.id)
        .map(([role]) => role);

      return toProviderSummary(connection, assignedRoles);
    });
  },

  getProviderDetail(providerId: string): ProviderDetailResponse {
    const connection = requireConnection(providerId);
    const models = providerModelRepository.findByConnectionId(connection.id);
    const assignments = getAssignments();

    return {
      provider: {
        id: connection.id,
        code: connection.id,
        templateCode: connection.templateCode,
        providerCode: connection.providerCode ?? null,
        displayName: connection.displayName,
        baseUrl: connection.baseUrl,
        apiKey: decryptSecret(connection.apiKeyEncrypted),
        hasApiKey: Boolean(connection.apiKeyEncrypted),
        status: connection.status,
        lastError: connection.lastError ?? null,
        lastSyncedAt: connection.lastSyncedAt ?? null,
        isSystem: connection.isSystem,
        capabilities: getProviderCapabilities(connection.templateCode),
      },
      models: models.map((model) => ({
        id: model.remoteModelId,
        name: model.modelName,
      })),
      assignments: {
        imageGeneration: toRoleAssignment(assignments.imageGeneration, connection),
        voice: toRoleAssignment(assignments.voice, connection),
      },
    };
  },

  createProviderConnection(payload: {
    templateCode: ProviderTemplateCode;
    displayName: string;
    baseUrl?: string;
    apiKey?: string;
  }): ProviderSummaryResponse {
    if (payload.templateCode !== "openai-compatible-custom") {
      throw new Error("Only custom OpenAI-compatible connections can be created.");
    }

    const template = getProviderTemplateDefinition(payload.templateCode);
    const connection = providerConnectionRepository.create({
      templateCode: payload.templateCode,
      providerCode: null,
      displayName: payload.displayName.trim() || template.displayName,
      baseUrl: payload.baseUrl?.trim() || template.defaultBaseUrl,
      apiKeyEncrypted: encryptSecret(payload.apiKey?.trim() ?? ""),
      isSystem: false,
      isEnabled: true,
      status: "idle",
      lastError: null,
      lastSyncedAt: null,
    });

    return toProviderSummary(connection, []);
  },

  saveProviderConnection(
    providerId: string,
    payload: { displayName?: string; baseUrl: string; apiKey: string },
  ) {
    const existing = resolveConnectionByIdOrCode(providerId);

    if (!existing) {
      throw new Error(PROVIDER_CONNECTION_NOT_FOUND_MESSAGE);
    }

    return providerConnectionRepository.update(existing.id, {
      displayName: payload.displayName?.trim() || existing.displayName,
      baseUrl: payload.baseUrl.trim() || existing.baseUrl,
      apiKeyEncrypted: encryptSecret(payload.apiKey.trim()),
      isEnabled: true,
      status: "idle",
      lastError: null,
    });
  },

  deleteProviderConnection(providerId: string) {
    const connection = requireConnection(providerId);

    if (connection.isSystem) {
      throw new Error("Built-in provider connections cannot be deleted.");
    }

    clearDefaultRoleBindingsForConnection(connection.id);
    providerConnectionRepository.delete(connection.id);
  },

  async syncProviderModels(providerId: string): Promise<SyncModelsResponse> {
    const connection = requireConnection(providerId);
    if(!getProviderCapabilities(connection.templateCode).supportsRoles.length)throw Error("Language-only provider template retired");

    providerConnectionRepository.updateStatus(
      connection.id,
      "syncing",
      null,
      connection.lastSyncedAt,
    );

    try {
      const models = await listProviderModels(
        connection.templateCode,
        connection.baseUrl,
        decryptSecret(connection.apiKeyEncrypted),
      );
      const syncedAt = nowIso();

      providerModelRepository.replaceForConnection(
        connection.id,
        models.map((model) => ({
          providerConnectionId: connection.id,
          providerCode: connection.providerCode ?? null,
          remoteModelId: model.id,
          modelName: model.name,
          rawPayloadJson: JSON.stringify(model.raw ?? model),
          isActive: true,
          syncedAt,
        })),
      );

      const updatedConnection = providerConnectionRepository.updateStatus(
        connection.id,
        "connected",
        null,
        syncedAt,
      );

      if (!updatedConnection) {
        throw new Error(FAILED_UPDATE_PROVIDER_STATUS_MESSAGE);
      }

      return {
        provider: toProviderSummary(
          updatedConnection,
          this.getProviderSummaries().find((provider) => provider.id === connection.id)
            ?.assignedRoles ?? [],
        ),
        models: models.map((model) => ({
          id: model.id,
          name: model.name,
        })),
      };
    } catch (err) {
      const errorMessage = getErrorMessage(err, "Unknown sync error");
      providerConnectionRepository.updateStatus(
        connection.id,
        "error",
        errorMessage,
        connection.lastSyncedAt,
      );
      throw err;
    }
  },

  selectRoleModel(
    providerId: string,
    role: NonLanguageModelType,
    remoteModelId: string,
    connectionPayload?: {
      displayName?: string;
      baseUrl?: string;
      apiKey?: string;
    },
  ) {
    if(!isNonLanguageModelType(role))throw Error("Model role retired");
    const connection = requireConnection(providerId);
    if (!supportsRoleForProvider(connection.templateCode, role)) {
      throw new Error(
        `Provider ${connection.displayName} does not support the ${role} role.`,
      );
    }

    if (
      connectionPayload &&
      (typeof connectionPayload.baseUrl === "string" ||
        typeof connectionPayload.apiKey === "string" ||
        typeof connectionPayload.displayName === "string")
    ) {
      this.saveProviderConnection(providerId, {
        displayName: connectionPayload.displayName,
        baseUrl: connectionPayload.baseUrl ?? "",
        apiKey: connectionPayload.apiKey ?? "",
      });
    }

    const normalizedRemoteModelId = remoteModelId.trim();
    if (!normalizedRemoteModelId) {
      throw new Error(PROVIDER_MODEL_NOT_FOUND_MESSAGE);
    }

    const providerModel = providerModelRepository.findByConnectionAndRemoteModelId(
      connection.id,
      normalizedRemoteModelId,
    );

    const params = buildDefaultParams(role);
    const updated = modelConfigRepository.upsertDefault({
      type: role,
      name: providerModel?.modelName ?? normalizedRemoteModelId,
      providerCode: connection.providerCode ?? null,
      providerConnectionId: connection.id,
      remoteModelId:
        providerModel && connection.providerCode === "cloudflare"
          ? providerModel.modelName
          : providerModel?.remoteModelId ?? normalizedRemoteModelId,
      params: JSON.stringify(params),
    });

    return {
      id: updated.id,
      type: updated.type,
      name: updated.name,
      providerCode: updated.providerCode ?? connection.id,
      providerConnectionId: updated.providerConnectionId ?? connection.id,
      providerConnectionDisplayName: connection.displayName,
      providerTemplateCode: connection.templateCode,
      remoteModelId: updated.remoteModelId ?? null,
      params: JSON.parse(updated.params),
      isDefault: updated.isDefault,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  },

  resetRoleModel(role: NonLanguageModelType) {
    if(!isNonLanguageModelType(role))throw Error("Model role retired");
    const updated = modelConfigRepository.upsertDefault({
      type: role,
      name: "",
      providerCode: null,
      providerConnectionId: null,
      remoteModelId: null,
      params: JSON.stringify(buildDefaultParams(role)),
    });

    return {
      id: updated.id,
      type: updated.type,
      name: updated.name,
      providerCode: null,
      providerConnectionId: null,
      providerConnectionDisplayName: null,
      providerTemplateCode: null,
      remoteModelId: updated.remoteModelId ?? null,
      params: JSON.parse(updated.params),
      isDefault: updated.isDefault,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
    };
  },
};
