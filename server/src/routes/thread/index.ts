import type { FastifyPluginAsync } from "fastify";
import { messageRepository, threadRepository } from "@/db/repositories/thread.repository.js";
import { notFound } from "@/utils/route-errors.js";
import { requireAuth } from "@/db/auth.db.js";
import { registerThreadMessageRoutes } from "./messages.routes.js";
import { registerThreadSkillReportRoutes } from "./skill-reports.routes.js";
import { registerThreadRoutes } from "./threads.routes.js";
import { registerWorkspaceFilesRoutes } from "./workspace-files.routes.js";
import { registerWorkspaceThreadPageRoutes } from "./workspace-thread-page.routes.js";

const threadRoute: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", async (request) => {
    if (!request.remoteDevice && !request.cloudRemoteCaller) return;
    const { id } = request.params as { id?: string };
    if (!id) return;
    const route = request.routeOptions.url;
    if (!route) throw notFound("Thread not found");
    const threadId = route.includes("/threads/:id")
      ? id
      : route.endsWith("/messages/:id")
        ? messageRepository.findById(id)?.threadId
        : undefined;
    if (threadId && threadRepository.findById(threadId, request.authUser!.id)?.temporary)
      throw notFound("Thread not found");
  });
  await registerThreadRoutes(app);
  await registerThreadMessageRoutes(app);
  await registerThreadSkillReportRoutes(app);
  await registerWorkspaceThreadPageRoutes(app);
  await registerWorkspaceFilesRoutes(app);
};

export default threadRoute;
