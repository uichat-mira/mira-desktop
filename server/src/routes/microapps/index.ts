import { getAuthUserFromRequest } from "@/db/auth.db.js";
import type { FastifyPluginAsync } from "fastify";
import { errorResponse, ErrorCodes } from "@/utils/index.js";
import officeSuiteRoutes from "./office-suite/index.js";

const microappsRoute: FastifyPluginAsync = async (app) => {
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

  await app.register(officeSuiteRoutes);
};

export default microappsRoute;
