import type { FastifyInstance } from "fastify";
import { roleService, type RoleContent } from "@/services/role.service.js";
import { success } from "@/utils/index.js";
import { badRequest, notFound, routeHandler } from "@/utils/route-errors.js";
import { roleRouteSchemas } from "./schemas.js";
import type { RoleListQuery, RoleMutationBody } from "./types.js";

const ROLE_NOT_FOUND_MESSAGE = "Role not found";
type VersionParams = { id: string; revisionId: string };
type Edit<Fields = unknown> = {
  Params: { id: string };
  Body: { expectedGeneration: number } & Fields;
};

function owned<T>(result: T | null) {
  if (!result) throw notFound(ROLE_NOT_FOUND_MESSAGE);
  return success(result);
}

// Fastify coerces numeric strings, booleans and single-item arrays before the handler.
async function checkOutputType({ body }: { body: RoleMutationBody }) {
  const profile = body?.llmProfile;
  const value = profile?.maxTokens;
  if (Array.isArray(body) || Array.isArray(profile) ||
      (value !== undefined && value !== null && typeof value !== "number")) {
    throw badRequest("Maximum output must be a positive integer.");
  }
}

export const registerRoleRoutes = async (app: FastifyInstance) => {
  app.get<{ Querystring: RoleListQuery }>(
    "/roles",
    { schema: roleRouteSchemas.listRoles },
    routeHandler("Failed to list roles", async (request) => {
      return success(
        roleService.listRoles({
          userId: request.authUser!.id,
          status: request.query.status,
          sortBy: request.query.sortBy,
          sortOrder: request.query.sortOrder,
        }),
      );
    }),
  );

  app.get<{ Params: { id: string } }>(
    "/roles/:id",
    { schema: roleRouteSchemas.getRole },
    routeHandler("Failed to get role", async (request) => {
      const role = roleService.getRoleById(
        request.params.id,
        request.authUser!.id,
      );
      if (!role) {
        throw notFound(ROLE_NOT_FOUND_MESSAGE);
      }
      return success(role);
    }),
  );

  app.post<{ Body: RoleMutationBody }>(
    "/roles",
    { schema: roleRouteSchemas.createRole, preValidation: checkOutputType },
    routeHandler("Failed to create role", async (request) => {
      const role = roleService.createRole({
        ...request.body,
        userId: request.authUser!.id,
      });
      return success(role, "Role created");
    }),
  );

  app.patch<{ Params: { id: string }; Body: RoleMutationBody }>(
    "/roles/:id",
    { schema: roleRouteSchemas.updateRole, preValidation: checkOutputType },
    routeHandler("Failed to update role", async (request) => {
      const role = roleService.updateRole(
        request.params.id,
        request.authUser!.id,
        request.body,
      );
      if (!role) {
        throw notFound(ROLE_NOT_FOUND_MESSAGE);
      }
      return success(role, "Role updated");
    }),
  );

  app.get<{ Params: { id: string } }>(
    "/roles/:id/versions",
    { schema: roleRouteSchemas.getRoleVersions },
    routeHandler("Failed to read role versions", async ({ params, authUser }) =>
      owned(roleService.getVersions(params.id, authUser!.id))),
  );

  app.get<{ Params: VersionParams }>(
    "/roles/:id/versions/:revisionId",
    { schema: roleRouteSchemas.getRoleVersion },
    routeHandler("Failed to read role version", async ({ params, authUser }) =>
      owned(roleService.getVersion(params.id, authUser!.id, params.revisionId))),
  );

  app.patch<Edit<{ content: RoleContent }>>(
    "/roles/:id/draft",
    { schema: roleRouteSchemas.saveRoleDraft },
    routeHandler("Failed to save role draft", async ({ params, body, authUser }) =>
      owned(roleService.saveDraft(params.id, authUser!.id, body.expectedGeneration, body.content))),
  );

  app.post<Edit>(
    "/roles/:id/publish",
    { schema: roleRouteSchemas.publishRoleDraft },
    routeHandler("Failed to publish role draft", async ({ params, body, authUser }) =>
      owned(roleService.publishDraft(params.id, authUser!.id, body.expectedGeneration))),
  );

  app.post<Edit<{ revisionId: string }>>(
    "/roles/:id/rollback",
    { schema: roleRouteSchemas.rollbackRole },
    routeHandler("Failed to restore role version", async ({ params, body, authUser }) =>
      owned(roleService.rollback(params.id, authUser!.id, body.expectedGeneration, body.revisionId))),
  );

  app.post<{ Params: VersionParams }>(
    "/roles/:id/versions/:revisionId/clone",
    { schema: roleRouteSchemas.cloneRole },
    routeHandler("Failed to clone role", async ({ params, authUser }) =>
      owned(roleService.cloneVersion(params.id, authUser!.id, params.revisionId))),
  );

  app.delete<{ Params: { id: string } }>(
    "/roles/:id",
    { schema: roleRouteSchemas.deleteRole },
    routeHandler("Failed to delete role", async (request) => {
      const deleted = roleService.deleteRole(
        request.params.id,
        request.authUser!.id,
      );
      if (!deleted) {
        throw notFound(ROLE_NOT_FOUND_MESSAGE);
      }
      return success({ deleted: true }, "Role deleted");
    }),
  );
};
