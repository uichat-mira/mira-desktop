import type { FastifyInstance, FastifyRequest } from "fastify";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { success } from "@/utils/response.js";
import { badRequest, unauthorized } from "@/utils/route-errors.js";
import type { createWenshuBuiltin } from "./builtin.js";

function profile(request: FastifyRequest) {
  const header = request.headers.authorization;
  const id =
    header?.startsWith("Bearer ") &&
    verifyLocalBrowserProfileToken(header.slice(7));
  if (!id) throw unauthorized("Local login required");
  return id;
}

export function registerWenshuRoutes(
  app: FastifyInstance,
  service: ReturnType<typeof createWenshuBuiltin>,
) {
  app.get("/wenshu/agent", async (request) =>
    success(service.view(profile(request))),
  );
  app.post("/wenshu/agent/check", async (request) =>
    success(await service.update(profile(request))),
  );
  app.post("/wenshu/agent/install", async (request) =>
    success(await service.install(profile(request))),
  );
  app.put<{ Body: { agentEnabled: boolean } }>(
    "/wenshu/agent",
    async (request) => {
      const owner = profile(request);
      if (typeof request.body?.agentEnabled !== "boolean")
        throw badRequest("Expected agentEnabled");
      return success(await service.update(owner, request.body.agentEnabled));
    },
  );
}
