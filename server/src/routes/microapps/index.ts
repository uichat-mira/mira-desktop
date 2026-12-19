import { getAuthUserFromRequest } from "@/db/auth.db.js";
import type { FastifyPluginAsync } from "fastify";
import { errorResponse, ErrorCodes } from "@/utils/index.js";
import type { EvolvingKnowledgeService } from "@/microapps/evolving-knowledge/index.js";
import evolvingKnowledgeRoutes from "./evolving-knowledge/index.js";
import officeSuiteRoutes from "./office-suite/index.js";

type MicroappsRouteOptions = {
  evolvingKnowledgeService?: EvolvingKnowledgeService;
};

const microappsRoute: FastifyPluginAsync<MicroappsRouteOptions> = async (
  app,
  options,
) => {
  app.addHook("preHandler", async (request, reply) => {
    const authUser = getAuthUserFromRequest(request);
    if (authUser) {
      request.authUser = authUser;
      return;
    }

    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply
        .code(401)
        .send(errorResponse("Missing auth token", ErrorCodes.UNAUTHORIZED));
    }

    return reply
      .code(401)
      .send(errorResponse("Invalid auth token", ErrorCodes.UNAUTHORIZED));
  });

  const evolvingKnowledgeService = options.evolvingKnowledgeService;

  await app.register(officeSuiteRoutes);

  if (evolvingKnowledgeService) {
    await app.register(evolvingKnowledgeRoutes, {
      service: evolvingKnowledgeService,
    });
  }
};

export default microappsRoute;
