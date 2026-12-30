import type { FastifyInstance } from "fastify";
import { agentLanguageModelBindingInputSchema } from "@/language-models/config";
import { z } from "zod";
import { previewIdentity, previewModel, previewRole, runPreviewTurn } from "@/services/role-preview";
import { PreviewSessions } from "@/services/role-preview-sessions";
import { badRequest, routeHandler } from "@/utils/route-errors";
import { success } from "@/utils/index";

const binding = agentLanguageModelBindingInputSchema.shape.binding.unwrap();
const draft = z.object({
  binding: binding.optional(),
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
  profileRoleId: z.string().trim().min(1).max(128).optional(),
  preferencesRoleId: z.string().trim().min(1).max(128).optional(),
  revisionId: z.string().trim().min(1).max(128).optional(),
}).strict();

const sessionParams = z.object({ id: z.string().uuid() });
const revision = z.number().int().nonnegative();
const stop = z.object({ revision }).strict();

const preview = draft.extend({
  question: z.string().trim().min(1),
  session: sessionParams.extend({ revision, retry: z.literal(true).optional() }).strict().optional(),
});

export function registerRolePreviewRoutes(app: FastifyInstance) {
  const sessions = new PreviewSessions();
  app.addHook("onClose", () => sessions.shutdown());

  app.get("/roles/preview/model", routeHandler("Failed to read preview model", async request => {
    const query = z.union([binding, z.object({}).strict()]).safeParse(request.query);
    if (!query.success) throw badRequest("Invalid preview model");
    return success(previewModel(request.authUser!.id, "providerId" in query.data ? query.data : undefined));
  },
  ));
  app.post("/roles/preview/sessions", routeHandler("Failed to open preview", async request => {
    const input = draft.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona preview");
    const owner = request.authUser!.id;
    return success(sessions.open(owner, previewIdentity(owner, input.data)));
  }));
  app.post("/roles/preview/sessions/:id/stop", routeHandler("Failed to stop preview", async request => {
    const params = sessionParams.safeParse(request.params);
    const body = stop.safeParse(request.body);
    if (!params.success || !body.success) throw badRequest("Invalid preview command");
    return success(await sessions.stop(request.authUser!.id, params.data.id, body.data.revision));
  }));
  app.delete("/roles/preview/sessions/:id", routeHandler("Failed to close preview", async request => {
    const input = sessionParams.safeParse(request.params);
    if (!input.success) throw badRequest("Invalid preview session");
    await sessions.close(request.authUser!.id, input.data.id);
    return success({ closed: true });
  }));
  app.post("/roles/preview/chat", routeHandler("Failed to preview persona", async (request, reply) => {
    const input = preview.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona preview");
    const controller = new AbortController();
    const cancel = () => controller.abort();
    reply.raw.once("close", cancel);
    try {
      if (reply.raw.destroyed) cancel();
      const owner = request.authUser!.id;
      const { session, ...turn } = input.data;
      if (!session) return success(await previewRole(owner, turn, controller.signal));
      return success(await sessions.run(owner, session, turn.question, controller.signal,
        (runtime, identity, signal, parent) => runPreviewTurn(owner, turn, signal, runtime, identity, parent)));
    } finally {
      reply.raw.off("close", cancel);
    }
  }));
}
