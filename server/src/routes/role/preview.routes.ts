import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { previewModel, previewRole } from "@/services/role-preview";
import { badRequest, routeHandler } from "@/utils/route-errors";
import { success } from "@/utils/index";

const preview = z.object({
  name: z.string().trim().min(1),
  prompt: z.object({
    description: z.string(),
    worldview: z.string(),
    persona: z.string(),
    scenario: z.string(),
    exampleDialogues: z.string(),
    style: z.string(),
    constraints: z.string(),
  }).partial().strict(),
  question: z.string().trim().min(1),
  preferencesRoleId: z.string().trim().min(1).max(128).optional(),
}).strict();

export function registerRolePreviewRoutes(app: FastifyInstance) {
  app.get("/roles/preview/model", routeHandler("Failed to read preview model", async request =>
    success(previewModel(request.authUser!.id)),
  ));
  app.post("/roles/preview/chat", routeHandler("Failed to preview persona", async (request, reply) => {
    const input = preview.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona preview");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      if (reply.raw.destroyed) cancel();
      return success(await previewRole(request.authUser!.id, input.data, controller.signal));
    } finally {
      reply.raw.off("close", cancel);
    }
  }));
}
