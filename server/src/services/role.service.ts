import { roleLifecycle } from "./role-lifecycle";
import { getBoundRole, disabledRoles } from "@/db/role-lifecycle";
import { roleConflict, roleRepository } from "@/db/repositories";
import {
  readRoleRevision, type StoredRoleContent,
} from "@/db/repositories/role-versions";
import { createAppError } from "@/utils/errors.js";
import type { Role, RoleStatus } from "@/db/schema";

export interface RolePromptResponse {
  description: string;
  worldview: string;
  persona: string;
  scenario: string;
  exampleDialogues: string;
  style: string;
  constraints: string;
}

export interface RoleLlmProfileResponse {
  temperature?: number;
  topP?: number;
  topK?: number;
  maxTokens?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
}

export interface RoleResponse {
  generation: number;
  revisionId: string;
  id: string;
  name: string;
  summary: string;
  avatarId: string | null;
  status: RoleStatus;
  tags: string[];
  prompt: RolePromptResponse;
  llmProfile: RoleLlmProfileResponse;
  createdAt: string;
  updatedAt: string;
}

export interface RoleListInput {
  userId: number;
  status?: RoleStatus;
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
}

export interface RoleMutationInput {
  expectedGeneration?: number;
  name?: string;
  summary?: string;
  avatarId?: string | null;
  status?: RoleStatus;
  tags?: string[];
  prompt?: Partial<RolePromptResponse>;
  llmProfile?: Omit<RoleLlmProfileResponse, "maxTokens"> & { maxTokens?: number | null };
}

const DEFAULT_PROMPT: RolePromptResponse = {
  description: "",
  worldview: "",
  persona: "",
  scenario: "",
  exampleDialogues: "",
  style: "",
  constraints: "",
};

const parseStringArray = (value: string | null | undefined): string[] => {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
};

const parsePrompt = (value: string | null | undefined): RolePromptResponse => {
  if (!value) {
    return { ...DEFAULT_PROMPT };
  }

  try {
    const parsed = JSON.parse(value) as Partial<RolePromptResponse>;
    return {
      description:
        typeof parsed.description === "string" ? parsed.description : "",
      worldview: typeof parsed.worldview === "string" ? parsed.worldview : "",
      persona: typeof parsed.persona === "string" ? parsed.persona : "",
      scenario: typeof parsed.scenario === "string" ? parsed.scenario : "",
      exampleDialogues:
        typeof parsed.exampleDialogues === "string"
          ? parsed.exampleDialogues
          : "",
      style: typeof parsed.style === "string" ? parsed.style : "",
      constraints:
        typeof parsed.constraints === "string" ? parsed.constraints : "",
    };
  } catch {
    return { ...DEFAULT_PROMPT };
  }
};

const normalizeTags = (tags: string[] | undefined) =>
  (tags ?? [])
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 3);

const normalizePrompt = (prompt: Partial<RolePromptResponse> | undefined) => {
  const nextPrompt = {
    ...DEFAULT_PROMPT,
    ...(prompt ?? {}),
  };

  return {
    description: nextPrompt.description.trim(),
    worldview: nextPrompt.worldview.trim(),
    persona: nextPrompt.persona.trim(),
    scenario: nextPrompt.scenario.trim(),
    exampleDialogues: nextPrompt.exampleDialogues.trim(),
    style: nextPrompt.style.trim(),
    constraints: nextPrompt.constraints.trim(),
  };
};

const sanitizeRoleLlmProfile = (
  profile: RoleMutationInput["llmProfile"],
): RoleLlmProfileResponse => {
  const nextProfile = profile ?? {};
  const sanitized: RoleLlmProfileResponse = {};

  if (typeof nextProfile.temperature === "number") {
    sanitized.temperature = nextProfile.temperature;
  }
  if (typeof nextProfile.topP === "number") {
    sanitized.topP = nextProfile.topP;
  }
  if (typeof nextProfile.topK === "number") {
    sanitized.topK = nextProfile.topK;
  }
  // A PATCH null overrides the existing value during the merge, then drops out of storage.
  if (typeof nextProfile.maxTokens === "number") {
    sanitized.maxTokens = nextProfile.maxTokens;
  }
  if (typeof nextProfile.frequencyPenalty === "number") {
    sanitized.frequencyPenalty = nextProfile.frequencyPenalty;
  }
  if (typeof nextProfile.presencePenalty === "number") {
    sanitized.presencePenalty = nextProfile.presencePenalty;
  }

  return sanitized;
};

const parseLlmProfile = (
  value: string | null | undefined,
): RoleLlmProfileResponse => {
  if (!value) {
    return {};
  }

  try {
    return sanitizeRoleLlmProfile(
      JSON.parse(value) as Partial<RoleLlmProfileResponse>,
    );
  } catch {
    return {};
  }
};

export type RoleContent = Pick<RoleResponse, "name" | "summary" | "avatarId" | "tags" | "prompt">;

function decodeContent(role: StoredRoleContent): RoleContent {
  return {
    name: role.name,
    summary: role.summary,
    avatarId: role.avatarId,
    tags: parseStringArray(role.tagsJson),
    prompt: parsePrompt(role.promptJson),
  };
}

function encodeContent(content: RoleContent): StoredRoleContent {
  return {
    name: content.name,
    summary: content.summary,
    avatarId: content.avatarId,
    tagsJson: JSON.stringify(content.tags),
    promptJson: JSON.stringify(content.prompt),
  };
}

const toRoleResponse = (role: Role): RoleResponse => ({
  ...decodeContent(role),
  id: role.id,
  generation: role.generation,
  revisionId: role.revisionId,
  status: role.status,
  llmProfile: parseLlmProfile(role.llmProfileJson),
  createdAt: role.createdAt,
  updatedAt: role.updatedAt,
});

function legacyEdit(existing: Role, input: RoleMutationInput) {
  return {
    ...(input.name !== undefined ? { name: input.name.trim() || existing.name } : {}),
    ...(input.summary !== undefined ? { summary: input.summary.trim() } : {}),
    ...(input.avatarId !== undefined ? { avatarId: input.avatarId } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.tags !== undefined ? { tagsJson: JSON.stringify(normalizeTags(input.tags)) } : {}),
    ...(input.prompt !== undefined ? {
      promptJson: JSON.stringify(normalizePrompt({
        ...parsePrompt(existing.promptJson), ...input.prompt,
      })),
    } : {}),
  };
}

function editRole(
  ...args: Parameters<typeof roleRepository.edit>
): RoleResponse | null {
  const updated = roleRepository.edit(...args);
  return updated ? toRoleResponse(updated) : null;
}

function requireRevision(role: Role, revisionId: string) {
  const version = readRoleRevision(role, revisionId);
  if (!version) {
    throw createAppError({ statusCode: 404, code: "NOT_FOUND", message: "Role version not found" });
  }
  return version;
}

export const roleService = {
  listRoles(input: RoleListInput): RoleResponse[] {
    const roles = roleRepository.list(input);
    if (input.status !== "active") return roles.map(toRoleResponse);
    const disabled = disabledRoles(input.userId);
    return roles.filter(role => !disabled.has(role.id)).map(toRoleResponse);
  },

  getThreadRole(userId: number, threadId: string, roleId: string) {
    const bound = getBoundRole(userId, threadId, roleId);
    return bound && { name: bound.name, revisionId: bound.revisionId, avatarId: bound.avatarId, prompt: parsePrompt(bound.promptJson) };
  },

  getRoleById(id: string, userId: number): RoleResponse | null {
    const role = roleRepository.findById(id, userId);
    return role ? toRoleResponse(role) : null;
  },

  createRole(input: RoleMutationInput & { userId: number }): RoleResponse {
    const created = roleRepository.create({
      userId: input.userId,
      name: input.name?.trim() || "Untitled Role",
      summary: input.summary?.trim() || "",
      avatarId: input.avatarId ?? null,
      status: input.status ?? "draft",
      tagsJson: JSON.stringify(normalizeTags(input.tags)),
      promptJson: JSON.stringify(normalizePrompt(input.prompt)),
      llmProfileJson: JSON.stringify(sanitizeRoleLlmProfile(input.llmProfile)),
    });

    return toRoleResponse(created);
  },

  updateRole(
    id: string,
    userId: number,
    input: RoleMutationInput,
  ): RoleResponse | null {
    return editRole(id, userId, input.expectedGeneration, (current, draft) => {
      const fields = legacyEdit(current, input);
      const publish = (Object.keys(fields) as (keyof typeof fields)[])
        .some((field) => fields[field] !== current[field]);
      if (publish && draft) throw roleConflict("A separate draft is pending.");
      return {
        publish,
        fields: {
          ...fields,
          ...(input.llmProfile !== undefined ? {
            llmProfileJson: JSON.stringify(sanitizeRoleLlmProfile({
              ...parseLlmProfile(current.llmProfileJson), ...input.llmProfile,
            })),
          } : {}),
        },
      };
    });
  },

  getVersions(id: string, userId: number) {
    const history = roleRepository.history(id, userId);
    if (!history) return null;
    const { role, versions } = history;
    const draft = history.draft ?? (role.status === "draft" ? role : null);
    return {
      personaId: role.id,
      generation: role.generation,
      currentRevisionId: role.status === "active" ? role.revisionId : null,
      draft: draft ? decodeContent(draft) : null,
      versions,
    };
  },

  getVersion(id: string, userId: number, revisionId: string) {
    const role = roleRepository.findById(id, userId);
    if (!role) return null;
    const revision = requireRevision(role, revisionId);
    return { ...revision, personaId: id, content: decodeContent(revision.content) };
  },

  saveDraft(id: string, userId: number, generation: number, content: RoleContent) {
    return editRole(id, userId, generation, () => ({ draft: encodeContent(content) }));
  },

  publishDraft(id: string, userId: number, generation: number) {
    return editRole(id, userId, generation, (current, draft) => {
      if (!draft && current.status !== "draft") throw roleConflict("No draft to publish.");
      return { fields: { ...draft, status: "active" }, publish: true, draft: null };
    });
  },

  rollback(id: string, userId: number, generation: number, revisionId: string) {
    return editRole(id, userId, generation, (current) => {
      const version = requireRevision(current, revisionId);
      if (version.status !== "active") throw roleConflict("Only published versions can be restored.");
      return { fields: { ...version.content, status: "active" }, restoreId: revisionId };
    });
  },

  cloneVersion(id: string, userId: number, revisionId: string) {
    const role = roleRepository.findById(id, userId);
    if (!role) return null;
    const { content } = requireRevision(role, revisionId);
    return toRoleResponse(roleLifecycle.clone(userId, id, revisionId, content));
  },

  deleteRole: roleLifecycle.deleteUnconfigured,
};
