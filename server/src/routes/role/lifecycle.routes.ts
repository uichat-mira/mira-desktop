import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roleLifecycle } from "@/services/role-lifecycle";
import { success } from "@/utils/index";
import { badRequest, routeHandler } from "@/utils/route-errors";

const generation = z.number().int().positive().safe();
const activate = z.object({ expectedGeneration: generation, enabled: z.boolean() }).strict();
const confirmation = z.object({
  expectedGeneration: generation,
  expectedRevision: z.number().int().nonnegative().safe(),
  confirmed: z.literal(true),
}).strict();
const uninstall = confirmation.extend({ preferences: z.enum(["keep", "clear"]) });
const restore = confirmation.extend({ retainedId: z.string().uuid() });
type Params = { Params: { id: string } };
type Version = { Params: { id: string; revisionId: string } };

export function registerRoleLifecycleRoutes(app: FastifyInstance) {
  app.get<Version>("/roles/:id/versions/:revisionId/avatar", routeHandler<Version>("Cannot read avatar", async request =>
    success(roleLifecycle.avatar(request.authUser!.id, request.params.id, request.params.revisionId)),
  ));

  app.get<Params>("/roles/:id/activation", routeHandler<Params>("Cannot read activation", async request =>
    success(roleLifecycle.inspect(request.authUser!.id, request.params.id)),
  ));

  app.patch<Params>("/roles/:id/activation", routeHandler<Params>("Cannot change activation", async request => {
    const input = activate.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid activation change");
    const { expectedGeneration, enabled } = input.data;
    return success(roleLifecycle.change(request.authUser!.id, request.params.id, expectedGeneration, enabled));
  }));

  app.post<Params>("/roles/:id/uninstall", routeHandler<Params>("Cannot uninstall role", async request => {
    const input = uninstall.safeParse(request.body);
    if (!input.success) throw badRequest("Confirm uninstall and choose whether to keep preferences");
    return success(roleLifecycle.uninstall(request.authUser!.id, request.params.id, input.data));
  }));

  app.get("/roles/retained-preferences", routeHandler("Cannot list saved preferences", async request =>
    success(roleLifecycle.retained(request.authUser!.id)),
  ));

  app.delete<Params>("/roles/retained-preferences/:id", routeHandler<Params>("Cannot delete saved preferences", async request =>
    success(roleLifecycle.discard(request.authUser!.id, request.params.id)),
  ));

  app.post<Params>("/roles/:id/restore-preferences", routeHandler<Params>("Cannot restore preferences", async request => {
    const input = restore.safeParse(request.body);
    if (!input.success) throw badRequest("Confirm saved preferences and target role");
    return success(roleLifecycle.restore(request.authUser!.id, request.params.id, input.data));
  }));
}
