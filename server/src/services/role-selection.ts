import { getSqlite } from "@/db";
import { roleConflict } from "@/db/repositories/role.repository";
import {
  pinRevision, readSelection, saveDefault, saveThreadSelection, selectRevision,
} from "@/db/role-selection";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { threadService } from "./thread.service";
import { badRequest, notFound } from "@/utils/route-errors";

type Choice = { roleId: string | null; revisionId?: string | null };
type Edit = Choice & { expectedGeneration: number };

function resolve(userId: number, choice: Choice) {
  if (choice.roleId === null) {
    if (choice.revisionId != null) throw badRequest("A version requires a persona.");
    return { roleId: null, revisionId: null };
  }
  return {
    roleId: choice.roleId,
    revisionId: selectRevision(userId, choice.roleId, choice.revisionId),
  };
}

function current(userId: number, threadId?: string) {
  if (threadId !== undefined && privateMemoryAudience(userId, threadId) !== "desktop") {
    throw notFound("Desktop conversation not found");
  }
  return readSelection(userId, threadId);
}

export function getPersonaSelection(userId: number, threadId?: string) {
  return getSqlite().transaction(() => current(userId, threadId))();
}

export function editPersonaSelection(userId: number, edit: Edit, threadId?: string) {
  return getSqlite().transaction(() => {
    const previous = current(userId, threadId);
    if (previous.generation !== edit.expectedGeneration) {
      throw roleConflict("Persona selection changed. Reload before saving again.");
    }
    const next = resolve(userId, edit);
    if (previous.roleId === next.roleId && previous.revisionId === next.revisionId) return previous;
    if (threadId === undefined) saveDefault(userId, next.revisionId);
    else saveThreadSelection(threadId, previous, next);
    return readSelection(userId, threadId);
  }).immediate();
}

// Only the local interactive creation route calls this. Internal channels,
// schedules and temporary conversations retain their own creation rules.
export function createDesktopThread(
  input: Parameters<typeof threadService.createThread>[0],
  roleRevisionId?: string | null,
) {
  if (roleRevisionId != null && !input.roleId) throw badRequest("A version requires a persona.");
  return getSqlite().transaction(() => {
    const choice = input.roleId === undefined
      ? readSelection(input.userId)
      : resolve(input.userId, { roleId: input.roleId, revisionId: roleRevisionId });
    const result = threadService.createThread({ ...input, roleId: choice.roleId });
    if (choice.revisionId) pinRevision(result.id, choice.revisionId);
    return result;
  }).immediate();
}
