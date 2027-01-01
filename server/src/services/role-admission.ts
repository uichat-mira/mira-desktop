import type { PersonaSource } from "@/agent/persona-expression";
import { readPreferenceGrant } from "@/db/repositories/role-preferences";
import { readRoleGrant } from "@/db/role-lifecycle";
import { badRequest } from "@/utils/route-errors";
import { rolePreferencesService } from "./role-preferences.service";
import { roleService } from "./role.service";

export function captureRole(userId: number, threadId: string, roleId: string, desktop: boolean) {
  const grant = readRoleGrant(userId, roleId);
  const role = roleService.getThreadRole(userId, threadId, roleId);
  if (!grant || !role) throw badRequest("当前人格已不可用，请重新选择后再发起对话。");
  const { revisionId, name, avatarId, prompt } = role;
  const binding = { roleId, grant, revisionId, name, avatarId };
  // Paired clients and the original owner channel retain their existing
  // role prompt. A host memory grant is not a desktop preference grant.
  const prefs = desktop ? rolePreferencesService.get(roleId, userId) : null;
  if (desktop && !prefs) throw badRequest("人格设置已变化，请重新选择。");
  const source: PersonaSource | undefined = desktop
    ? { name, prompt, preferences: prefs ?? undefined } : undefined;
  const fields = prefs && (prefs.address || prefs.selfName || prefs.tone || prefs.feedbackStyle);
  const preferenceGrant = fields ? readPreferenceGrant(roleId, userId) : null;
  if (fields && !preferenceGrant) throw badRequest("相处偏好已变化，请重试。");
  return {
    binding, source,
    snapshot: {
      ...(prefs && { preferenceRevision: prefs.revision }),
      ...(preferenceGrant && { preferenceGrant }),
    },
    assertCurrent() {
      if (readRoleGrant(userId, roleId) !== grant ||
          (preferenceGrant && readPreferenceGrant(roleId, userId) !== preferenceGrant)) {
        throw badRequest("人格或相处偏好已撤销，请核对后重试。");
      }
    },
  };
}
