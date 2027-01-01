import { createHash } from "node:crypto";
import { getSqlite } from "@/db";
import {
  markPreferenceUndone, preferenceReceipt, recordPreferenceReceipt,
} from "@/db/repositories/role-chat-preferences";
import { roleRepository } from "@/db/repositories/role.repository";
import { readRoleGrant } from "@/db/role-lifecycle";
import { readSelection } from "@/db/role-selection";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { rolePreferencesService, type PreferenceChanges } from "./role-preferences.service";

export type { PreferenceChanges };

export type RoleChatTarget = {
  threadId: string;
  selectionGeneration: number;
  selectedRoleId: string | null;
  selectedRevisionId: string | null;
  roleId: string;
  name: string;
  generation: number;
  grant: string;
  revision: number;
};

// A pinned older revision can still display a name a second instance now
// uses. Consider both identities and never silently choose between them.
function named(userId: number, name: string, pin: ReturnType<typeof readSelection>) {
  const matches = getSqlite().prepare<[number, string], { id: string }>(
    "SELECT id FROM roles WHERE user_id=? AND status='active' AND name=? LIMIT 2",
  ).all(userId, name);
  const ids = new Set(matches.map(row => row.id));
  if (pin.roleId && pin.name === name) ids.add(pin.roleId);
  if (ids.size === 1) return ids.values().next().value;
}

function capture(userId: number, threadId: string, roleId: string): RoleChatTarget | null {
  return getSqlite().transaction(() => {
    if (privateMemoryAudience(userId, threadId) !== "desktop") return null;
    const role = roleRepository.findById(roleId, userId);
    if (role?.status !== "active") return null;
    const grant = readRoleGrant(userId, roleId);
    const preferences = rolePreferencesService.get(roleId, userId);
    if (!grant || !preferences) return null;
    // A named target may differ from the role pinned to the original reply.
    const pin = readSelection(userId, threadId);
    return {
      threadId, selectionGeneration: pin.generation,
      selectedRoleId: pin.roleId, selectedRevisionId: pin.revisionId,
      roleId, name: pin.roleId === roleId ? pin.name! : role.name,
      generation: role.generation, grant, revision: preferences.revision,
    };
  })();
}

function current(userId: number, threadId: string, target: RoleChatTarget) {
  const live = capture(userId, threadId, target.roleId);
  return !!live && live.threadId === target.threadId &&
    live.selectionGeneration === target.selectionGeneration &&
    live.selectedRoleId === target.selectedRoleId && live.selectedRevisionId === target.selectedRevisionId &&
    live.generation === target.generation && live.grant === target.grant &&
    live.revision === target.revision && live.name === target.name;
}

function read(userId: number, operationId: string) {
  const row = preferenceReceipt(userId, operationId);
  if (!row || privateMemoryAudience(userId, row.threadId) !== "desktop") return null;
  const { roleId, revision } = row;
  return {
    roleId, revision, state: row.undone ? "undone" as const : "done" as const,
    canUndo: row.previous !== null && rolePreferencesService.get(roleId, userId)?.revision === revision,
  };
}

function apply(
  userId: number, threadId: string, operationId: string, target: RoleChatTarget, changes: PreferenceChanges,
) {
  return getSqlite().transaction(() => {
    const { roleId, revision } = target;
    const keys = (Object.keys(changes) as (keyof PreferenceChanges)[]).filter(k => changes[k] !== undefined);
    if (!keys.length || !operationId || threadId !== target.threadId) return null;
    const requestDigest = createHash("sha256").update(JSON.stringify([target, changes])).digest("hex");
    const receipt = preferenceReceipt(userId, operationId);
    if (receipt) return receipt.requestDigest === requestDigest ? read(userId, operationId) : null;

    if (!current(userId, threadId, target)) return null;
    const before = rolePreferencesService.get(roleId, userId)!;
    const saved = rolePreferencesService.update(roleId, userId, revision, changes);
    if (!saved) return null;
    const previous = Object.fromEntries(keys.map(k => [k, before[k] ?? null]));
    recordPreferenceReceipt(userId, operationId, {
      roleId, threadId, requestDigest, revision: saved.revision, previous: JSON.stringify(previous),
    });
    return read(userId, operationId);
  }).immediate();
}

function undo(userId: number, threadId: string, operationId: string, target: RoleChatTarget) {
  return getSqlite().transaction(() => {
    const receipt = preferenceReceipt(userId, operationId);
    if (!receipt || receipt.roleId !== target.roleId || receipt.threadId !== threadId ||
        target.threadId !== threadId) return null;
    if (receipt.undone) return read(userId, operationId);
    if (!receipt.previous || receipt.revision !== target.revision + 1 ||
        !current(userId, threadId, { ...target, revision: receipt.revision })) return null;
    const saved = rolePreferencesService.update(
      target.roleId, userId, receipt.revision, JSON.parse(receipt.previous),
    );
    if (!saved) return null;
    markPreferenceUndone(userId, operationId, target.roleId, saved.revision);
    return read(userId, operationId);
  }).immediate();
}

export const roleChatPreferences = { named, capture, current, read, apply, undo };
