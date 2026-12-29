import { ROLE_STATUS_VALUES } from "@/constants/domain.js";
import {
  deletedResponseSchema,
  errorEnvelope,
  idParamsSchema,
  successEnvelope,
} from "@/routes/schema-helpers.js";

const rolePromptSchema = {
  type: "object",
  required: [
    "description",
    "worldview",
    "persona",
    "scenario",
    "exampleDialogues",
    "style",
    "constraints",
  ],
  additionalProperties: false,
  properties: {
    description: { type: "string" },
    worldview: { type: "string" },
    persona: { type: "string" },
    scenario: { type: "string" },
    exampleDialogues: { type: "string" },
    style: { type: "string" },
    constraints: { type: "string" },
  },
} as const;

const roleLlmProfileSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    temperature: { type: "number" },
    topP: { type: "number" },
    topK: { type: "number" },
    maxTokens: { type: "number" },
    frequencyPenalty: { type: "number" },
    presencePenalty: { type: "number" },
  },
} as const;

export const roleSchema = {
  type: "object",
  required: [
    "id",
    "generation",
    "revisionId",
    "name",
    "summary",
    "avatarId",
    "status",
    "tags",
    "prompt",
    "llmProfile",
    "createdAt",
    "updatedAt",
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    generation: { type: "integer" },
    revisionId: { type: "string" },
    name: { type: "string" },
    summary: { type: "string" },
    avatarId: { type: ["string", "null"] },
    status: { type: "string", enum: ROLE_STATUS_VALUES },
    tags: {
      type: "array",
      items: { type: "string" },
    },
    prompt: rolePromptSchema,
    llmProfile: roleLlmProfileSchema,
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

const outputLimit = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER } as const;
const profileInput = (allowClear: boolean) => ({
  ...roleLlmProfileSchema,
  properties: {
    ...roleLlmProfileSchema.properties,
    maxTokens: allowClear ? { ...outputLimit, type: ["integer", "null"] } : outputLimit,
  },
});

const roleMutationBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    summary: { type: "string" },
    avatarId: { type: ["string", "null"] },
    status: { type: "string", enum: ROLE_STATUS_VALUES },
    tags: {
      type: "array",
      items: { type: "string" },
      maxItems: 3,
    },
    prompt: {
      type: "object",
      additionalProperties: false,
      properties: rolePromptSchema.properties,
    },
    llmProfile: profileInput(false),
  },
} as const;

const revisionId = { type: "string", minLength: 1 };
const generation = { type: "integer", minimum: 1 };
const revisionParams = {
  ...idParamsSchema,
  required: ["id", "revisionId"],
  properties: { ...idParamsSchema.properties, revisionId },
};

const content = {
  type: "object",
  additionalProperties: false,
  required: ["name", "summary", "avatarId", "tags", "prompt"],
  properties: {
    name: { type: "string", pattern: "\\S" },
    summary: roleSchema.properties.summary,
    avatarId: roleSchema.properties.avatarId,
    tags: roleMutationBodySchema.properties.tags,
    prompt: rolePromptSchema,
  },
};

const version = {
  type: "object",
  additionalProperties: false,
  required: ["revisionId", "status", "createdAt", "source"],
  properties: {
    revisionId,
    status: roleSchema.properties.status,
    createdAt: { type: "string" },
    source: {
      type: ["object", "null"],
      additionalProperties: false,
      properties: {
        packageId: { type: "string" },
        version: { type: "string" },
        sha256: { type: "string" },
      },
    },
  },
};

const history = {
  type: "object",
  required: ["personaId", "generation", "currentRevisionId", "draft", "versions"],
  properties: {
    personaId: { type: "string" },
    generation,
    currentRevisionId: { type: ["string", "null"] },
    draft: { ...content, type: ["object", "null"] },
    versions: { type: "array", items: version },
  },
};

const roleOperation = (operationId: string, data: object, params: object = idParamsSchema) => ({
  operationId,
  tags: ["Role"],
  params,
  response: {
    200: successEnvelope({ ...data }),
    400: errorEnvelope,
    404: errorEnvelope,
    409: errorEnvelope,
    500: errorEnvelope,
  },
});

function editOperation(operationId: string, fields: Record<string, unknown> = {}) {
  return {
    ...roleOperation(operationId, roleSchema),
    body: {
      type: "object",
      required: ["expectedGeneration", ...Object.keys(fields)],
      additionalProperties: false,
      properties: { expectedGeneration: generation, ...fields },
    },
  };
}

export const roleRouteSchemas = {
  getRoleVersions: roleOperation("getRoleVersions", history),
  getRoleVersion: roleOperation("getRoleVersion", {
    ...version,
    required: [...version.required, "personaId", "content"],
    properties: { ...version.properties, personaId: { type: "string" }, content },
  }, revisionParams),
  saveRoleDraft: editOperation("saveRoleDraft", { content }),
  publishRoleDraft: editOperation("publishRoleDraft"),
  rollbackRole: editOperation("rollbackRole", { revisionId }),
  cloneRole: roleOperation("cloneRole", roleSchema, revisionParams),
  listRoles: {
    tags: ["Role"],
    summary: "List roles",
    operationId: "listRoles",
    querystring: {
      type: "object",
      additionalProperties: false,
      properties: {
        status: {
          type: "string",
          enum: ROLE_STATUS_VALUES,
        },
        sortBy: {
          type: "string",
          enum: ["createdAt", "updatedAt", "name"],
        },
        sortOrder: {
          type: "string",
          enum: ["asc", "desc"],
        },
      },
    },
    response: {
      200: successEnvelope({
        type: "array",
        items: roleSchema,
      }),
      500: errorEnvelope,
    },
  },
  getRole: {
    tags: ["Role"],
    summary: "Get role detail",
    operationId: "getRole",
    params: idParamsSchema,
    response: {
      200: successEnvelope(roleSchema),
      404: errorEnvelope,
      500: errorEnvelope,
    },
  },
  createRole: {
    tags: ["Role"],
    summary: "Create role",
    operationId: "createRole",
    body: roleMutationBodySchema,
    response: {
      200: successEnvelope(roleSchema),
      500: errorEnvelope,
    },
  },
  updateRole: {
    ...roleOperation("updateRole", roleSchema),
    summary: "Update role",
    body: {
      ...roleMutationBodySchema,
      properties: {
        ...roleMutationBodySchema.properties,
        expectedGeneration: generation,
        llmProfile: profileInput(true),
      },
    },
  },
  deleteRole: {
    tags: ["Role"],
    summary: "Delete role",
    operationId: "deleteRole",
    params: idParamsSchema,
    response: {
      200: successEnvelope(deletedResponseSchema),
      404: errorEnvelope,
      500: errorEnvelope,
    },
  },
} as const;
