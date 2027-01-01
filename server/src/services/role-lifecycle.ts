import { randomUUID } from "node:crypto";
import { getSqlite } from "@/db";
import { roleConflict, roleRepository } from "@/db/repositories/role.repository";
import { readRoleAvatar, recordRoleAssets } from "@/db/repositories/role-installations";
import type { StoredRoleContent } from "@/db/repositories/role-versions";
import { readRoleGrant, setRoleEnabled } from "@/db/role-lifecycle";
import { rolePreferencesService, type PreferenceChanges } from "./role-preferences.service";
import { notFound } from "@/utils/route-errors";

type Target = { expectedGeneration: number; expectedRevision: number };

function owned(id: string, userId: number) {
  const role = roleRepository.findById(id, userId);
  if (!role) throw notFound("Role not found");
  return role;
}

function inspect(userId: number, id: string) {
  const role = owned(id, userId);
  return {
    personaId: id,
    generation: role.generation,
    enabled: !!readRoleGrant(userId, id) && role.status === "active",
    // In-flight work keeps its original binding even after the thread switches.
    activeRuns: getSqlite().prepare<[number, string], { count: number }>(`
      SELECT COUNT(*) AS count FROM agent_runs
      WHERE user_id = ? AND status IN ('queued', 'running', 'waiting_approval', 'waiting_user')
        AND runtime_input_json ->> '$.roleBinding.roleId' = ?
    `).get(userId, id)!.count,
  };
}

function verify(userId: number, id: string, target: Target) {
  const role = owned(id, userId);
  const settings = rolePreferencesService.get(id, userId);
  if (!settings || role.generation !== target.expectedGeneration ||
      settings.revision !== target.expectedRevision) {
    throw roleConflict("The role or its preferences changed. Review again.");
  }
  const { personaId: _id, revision: _revision, ...preferences } = settings;
  return { role, preferences };
}

function uninstall(userId: number, id: string, target: Target & { preferences: "keep" | "clear" }) {
  const db = getSqlite();
  return db.transaction(() => {
    const { role, preferences } = verify(userId, id, target);
    let retainedId: string | null = null;
    if (target.preferences === "keep" && Object.keys(preferences).length) {
      retainedId = randomUUID();
      db.prepare(`
        INSERT INTO retained_role_preferences (id, user_id, name, saved_at, preferences)
        VALUES (?,?,?,?,?)
      `).run(retainedId, userId, role.name, new Date().toISOString(), JSON.stringify(preferences));
    }
    // The role FK detaches threads and removes versions and local settings.
    // Existing Run display snapshots are deliberately independent of that FK.
    if (!roleRepository.deleteById(id)) throw roleConflict("Role changed");
    return { personaId: id, retainedId };
  }).immediate();
}

function discard(userId: number, retainedId: string) {
  const deleted = getSqlite().prepare(
    "DELETE FROM retained_role_preferences WHERE id=? AND user_id=?",
  ).run(retainedId, userId);
  if (!deleted.changes) throw notFound("Saved preferences not found");
  return { deleted: true };
}

function restore(userId: number, id: string, target: Target & { retainedId: string }) {
  const db = getSqlite();
  return db.transaction(() => {
    const { preferences } = verify(userId, id, target);
    if (Object.keys(preferences).length) throw roleConflict("Clear the target preferences first.");
    const saved = db.prepare<[string, number], { preferences: string }>(
      "SELECT preferences FROM retained_role_preferences WHERE id=? AND user_id=?",
    ).get(target.retainedId, userId);
    if (!saved) throw notFound("Saved preferences not found");
    const restored = rolePreferencesService.update(
      id, userId, target.expectedRevision, JSON.parse(saved.preferences) as PreferenceChanges,
    );
    if (!restored) throw notFound("Role not found");
    discard(userId, target.retainedId);
    return restored;
  }).immediate();
}

export const roleLifecycle = {
  inspect,
  avatar(userId: number, id: string, revisionId: string) {
    const data = readRoleAvatar(userId, id, revisionId);
    if (!data) throw notFound("Role avatar not found");
    return { avatarBase64: data.toString("base64") };
  },
  clone(userId: number, id: string, revisionId: string, content: StoredRoleContent) {
    return getSqlite().transaction(() => {
      const copy = roleRepository.create({ ...content, userId, status: "draft" });
      if (content.avatarId?.startsWith("package:")) {
        const avatar = readRoleAvatar(userId, id, revisionId);
        if (!avatar) throw roleConflict("The original avatar is unavailable.");
        // A local draft keeps only the sanitized image, never a package identity.
        recordRoleAssets(copy.revisionId, JSON.stringify({ kind: "local-avatar" }), avatar);
      }
      return copy;
    }).immediate();
  },
  // The legacy endpoint has no preference choice or package confirmation.
  deleteUnconfigured(id: string, userId: number) {
    return getSqlite().transaction(() => {
      const history = roleRepository.history(id, userId);
      if (!history) return false;
      const settings = rolePreferencesService.get(id, userId);
      if (history.versions.some(version => version.source) ||
          settings?.address || settings?.selfName || settings?.tone || settings?.feedbackStyle) {
        throw roleConflict("Confirm removal and choose whether to keep preferences.");
      }
      return roleRepository.deleteById(id);
    }).immediate();
  },
  uninstall,
  restore,
  discard,
  change(userId: number, id: string, expectedGeneration: number, enabled: boolean) {
    if (!setRoleEnabled(userId, id, expectedGeneration, enabled)) throw notFound("Role not found");
    return inspect(userId, id);
  },
  retained(userId: number) {
    return getSqlite().prepare<[number], {
      retainedId: string; name: string; savedAt: string; preferences: string;
    }>(`
      SELECT id AS retainedId, name, saved_at AS savedAt, preferences
      FROM retained_role_preferences WHERE user_id=? ORDER BY saved_at DESC
    `).all(userId).map(row => ({ ...row, preferences: JSON.parse(row.preferences) as PreferenceChanges }));
  },
};
