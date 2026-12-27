import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { editPersonaSelection, getPersonaSelection } from "@/services/role-selection";
import { getPersonaAvatar } from "@/db/role-avatars";
import { success } from "@/utils/index";
import { badRequest, notFound, routeHandler } from "@/utils/route-errors";

const selection = z.object({
  expectedGeneration: z.number().int().nonnegative().safe(),
  roleId: z.string().min(1).max(128).nullable(),
  revisionId: z.string().min(1).max(128).nullish(),
}).strict();

type Params = { Params: { id?: string } };

export function registerRoleSelectionRoutes(app: FastifyInstance) {
  type Avatar = { Params: { sha256: string } };
  app.get<Avatar>("/roles/persona-avatar/:sha256", routeHandler<Avatar>("Failed to read avatar", async request => {
    const { sha256 } = request.params;
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw badRequest("Invalid avatar identifier");
    const avatar = getPersonaAvatar(request.authUser!.id, sha256);
    if (!avatar) throw notFound("Avatar not found");
    return success(avatar);
  }));

  for (const path of ["/threads/:id/persona", "/roles/default-persona"]) {
    app.get<Params>(path, routeHandler<Params>("Failed to read persona selection", async request =>
      success(getPersonaSelection(request.authUser!.id, request.params.id)),
    ));
    app.patch<Params>(path, routeHandler<Params>("Failed to update persona selection", async request => {
      const input = selection.safeParse(request.body);
      if (!input.success) throw badRequest("Invalid persona selection");
      return success(editPersonaSelection(request.authUser!.id, input.data, request.params.id));
    }));
  }
}
