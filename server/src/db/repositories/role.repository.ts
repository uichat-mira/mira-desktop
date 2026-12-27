import { and, asc, desc, eq } from "drizzle-orm";
import { getDb, getSqlite } from "@/db";
import { createAppError } from "@/utils/errors.js";
import {
  listRoleRevisions, readRoleDraft, recordRoleRevision, writeRoleDraft,
  type RolePackageSource, type StoredRoleContent,
} from "./role-versions";
import { roles, type NewRole, type Role, type RoleStatus } from "@/db/schema";
import { nowIso } from "@/utils/time.js";

export interface RoleListFilters {
  userId: number;
  status?: RoleStatus;
  sortBy?: "createdAt" | "updatedAt" | "name";
  sortOrder?: "asc" | "desc";
}

type RoleChange = {
  fields?: Partial<StoredRoleContent & Pick<Role, "llmProfileJson" | "status">>;
  draft?: StoredRoleContent | null;
  publish?: boolean;
  source?: RolePackageSource;
  restoreId?: string;
};

export const roleConflict = (message: string) =>
  createAppError({ statusCode: 409, code: "ROLE_CONFLICT", message });

export const roleRepository = {
  list(filters: RoleListFilters): Role[] {
    const db = getDb();
    const conditions = [eq(roles.userId, filters.userId)];

    if (filters.status) {
      conditions.push(eq(roles.status, filters.status));
    }

    const orderColumn =
      filters.sortBy === "createdAt"
        ? roles.createdAt
        : filters.sortBy === "name"
          ? roles.name
          : roles.updatedAt;

    return db
      .select()
      .from(roles)
      .where(and(...conditions))
      .orderBy(
        filters.sortOrder === "asc" ? asc(orderColumn) : desc(orderColumn),
      )
      .all();
  },

  findById(id: string, userId?: number): Role | undefined {
    const db = getDb();
    const conditions = [eq(roles.id, id)];

    if (userId !== undefined) {
      conditions.push(eq(roles.userId, userId));
    }

    return db
      .select()
      .from(roles)
      .where(and(...conditions))
      .limit(1)
      .get();
  },

  create(
    data: Omit<NewRole, "id" | "createdAt" | "updatedAt" | "generation" | "revisionId">,
    source?: RolePackageSource,
  ): Role {
    return getSqlite().transaction(() => {
      const now = nowIso();
      const role = getDb().insert(roles).values({
        ...data,
        createdAt: now,
        updatedAt: now,
      }).returning().get();
      recordRoleRevision(role.id, source);
      return role;
    })();
  },

  history(id: string, userId: number) {
    return getSqlite().transaction(() => {
      const role = roleRepository.findById(id, userId);
      if (!role) return null;
      return { role, draft: readRoleDraft(role), versions: listRoleRevisions(role) };
    })();
  },

  edit(
    id: string,
    userId: number,
    expectedGeneration: number | undefined,
    change: (role: Role, draft: StoredRoleContent | null) => RoleChange,
  ): Role | null {
    return getSqlite().transaction(() => {
      const current = roleRepository.findById(id, userId);
      if (!current) return null;
      // A pre-versioning editor can finish its first save after the upgrade.
      if (current.generation !== (expectedGeneration ?? 1)) {
        throw roleConflict("Role changed. Reload before saving again.");
      }

      const edit = change(current, readRoleDraft(current));
      if (edit.draft !== undefined) writeRoleDraft(current, edit.draft);
      const updated = getDb().update(roles).set({
        ...edit.fields,
        revisionId: edit.publish ? crypto.randomUUID() : edit.restoreId,
        generation: current.generation + 1,
        updatedAt: nowIso(),
      }).where(and(eq(roles.id, id), eq(roles.userId, userId)))
        .returning().get();
      if (edit.publish) recordRoleRevision(id, edit.source);
      return updated;
    }).immediate();
  },

  deleteById(id: string): boolean {
    const db = getDb();
    const result = db.delete(roles).where(eq(roles.id, id)).run();
    return result.changes > 0;
  },
};
