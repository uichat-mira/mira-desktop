import type { RoleSummary } from "@/shared/api/roles";
import type { BuiltinAvatarOption } from "@/shared/avatars";
import type { ChatThreadContextTag } from "@/shared/uchat/core";

export const resolveActiveRoleId = ({
  hasPersistedThread,
  persistedRoleId,
  welcomeRoleId,
}: {
  hasPersistedThread: boolean;
  persistedRoleId: string | null | undefined;
  welcomeRoleId: string | null;
}) => {
  if (hasPersistedThread) {
    return persistedRoleId ?? null;
  }

  return persistedRoleId ?? welcomeRoleId;
};

export const resolveRoleAvatarSrc = (
  avatarId: string | null,
  avatarOptions: BuiltinAvatarOption[],
) =>
  avatarId
    ? avatarOptions.find((option) => option.id === avatarId)?.src ?? null
    : null;

export const upsertRoleSummary = (
  roles: RoleSummary[],
  nextRole: RoleSummary,
): RoleSummary[] => {
  const existingIndex = roles.findIndex((role) => role.id === nextRole.id);
  if (existingIndex < 0) {
    return [nextRole, ...roles];
  }

  const nextRoles = [...roles];
  nextRoles[existingIndex] = nextRole;
  return nextRoles;
};

export const buildThreadContextTags = ({
  role,
  roleAvatarSrc,
}: {
  role: Pick<RoleSummary, "id" | "name" | "summary"> | null;
  roleAvatarSrc: string | null;
}): ChatThreadContextTag[] => {
  const tags: ChatThreadContextTag[] = [];

  if (role) {
    tags.push({
      id: `role:${role.id}`,
      kind: "role",
      label: role.name,
      tooltip: role.summary || role.name,
      removable: true,
      avatarSrc: roleAvatarSrc ?? undefined,
    });
  }

  return tags;
};

export const formatRoleReplyingLabel = (
  roleName: string | null,
  defaultLabel: string,
  suffix: string,
) => (roleName ? `${roleName}${suffix}` : defaultLabel);
