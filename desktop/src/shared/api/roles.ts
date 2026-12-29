import { del, get, patch, post } from "../lib/request";
import type {
  RoleDraft,
  RoleLlmProfile,
  RoleRecord,
  RoleStatus,
} from "@/features/Settings/pages/Personas/types";

export interface RoleSummary extends RoleRecord {
  revisionId: string;
  generation: number;
  createdAt: string;
  updatedAt: string;
}

export interface RoleMutationPayload {
  expectedGeneration?: number;
  name?: string;
  summary?: string;
  avatarId?: string | null;
  status?: RoleStatus;
  tags?: string[];
  prompt?: Partial<RoleDraft>;
  llmProfile?: Partial<RoleLlmProfile>;
}

export interface ListRolesParams {
  status?: RoleStatus;
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
}

export async function listRoles(
  params?: ListRolesParams,
): Promise<RoleSummary[]> {
  return get<RoleSummary[]>("/roles", { params });
}

export async function getRoleById(roleId: string): Promise<RoleSummary> {
  return get<RoleSummary>(`/roles/${roleId}`);
}

export async function createRole(
  payload: RoleMutationPayload,
): Promise<RoleSummary> {
  return post<RoleSummary>("/roles", payload);
}

export async function updateRole(
  roleId: string,
  payload: Omit<RoleMutationPayload, "llmProfile"> & {
    llmProfile?: Omit<RoleLlmProfile, "maxTokens"> & { maxTokens?: number | null };
  },
): Promise<RoleSummary> {
  return patch<RoleSummary>(`/roles/${roleId}`, payload);
}

export async function deleteRole(
  roleId: string,
): Promise<{ deleted: boolean }> {
  return del<{ deleted: boolean }>(`/roles/${roleId}`);
}

export type RoleContent = Pick<RoleRecord, "name" | "summary" | "avatarId" | "tags" | "prompt">;

export interface RoleRevisionInfo {
  revisionId: string;
  createdAt: string;
  status: RoleStatus;
  source: { packageId: string; version: string; sha256: string } | null;
}

export interface RoleHistory {
  personaId: string;
  generation: number;
  currentRevisionId: string | null;
  draft: RoleContent | null;
  versions: RoleRevisionInfo[];
}

export function getRoleVersions(id: string) {
  return get<RoleHistory>(`/roles/${id}/versions`);
}

export function getRoleVersion(id: string, revisionId: string) {
  return get<RoleRevisionInfo & { personaId: string; content: RoleContent }>(
    `/roles/${id}/versions/${revisionId}`,
  );
}

export function saveRoleDraft(id: string, expectedGeneration: number, content: RoleContent) {
  return patch<RoleSummary>(`/roles/${id}/draft`, { expectedGeneration, content });
}

export function publishRoleDraft(id: string, expectedGeneration: number) {
  return post<RoleSummary>(`/roles/${id}/publish`, { expectedGeneration });
}

export function rollbackRole(id: string, expectedGeneration: number, revisionId: string) {
  return post<RoleSummary>(`/roles/${id}/rollback`, { expectedGeneration, revisionId });
}

export function cloneRole(id: string, revisionId: string) {
  return post<RoleSummary>(`/roles/${id}/versions/${revisionId}/clone`, {});
}
