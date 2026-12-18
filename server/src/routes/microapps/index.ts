import { getAuthUserFromRequest } from "@/db/auth.db.js";
import type { FastifyPluginAsync } from "fastify";
import { errorResponse, ErrorCodes } from "@/utils/index.js";
import type { TtsService } from "@/microapps/tts/index.js";
import type { EvolvingKnowledgeService } from "@/microapps/evolving-knowledge/index.js";
import { success } from "@/utils/index.js";
import { badRequest, notFound, routeHandler } from "@/utils/route-errors.js";
import evolvingKnowledgeRoutes from "./evolving-knowledge/index.js";
import officeSuiteRoutes from "./office-suite/index.js";
import ttsRoutes from "./tts/index.js";
import { microAppCapabilityService } from "@/services/micro-app-capability.service.js";
import type { MicroAppProviderId } from "@/db/repositories/micro-app-capability-bindings.repository.js";
import { imageReadiness } from "@/tools/native/generate-image.tool";
import { microAppProviderConfigsRepository } from "@/db/repositories/micro-app-provider-configs.repository.js";

type MicroappsRouteOptions = {
  ttsService?: TtsService;
  evolvingKnowledgeService?: EvolvingKnowledgeService;
};

const microappsRoute: FastifyPluginAsync<MicroappsRouteOptions> = async (
  app,
  options,
) => {
  app.addHook("preHandler", async (request, reply) => {
    if (request.url.split("?")[0].startsWith("/microapps/tts/ref-audios/")) {
      return;
    }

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

  app.put<{Body: {enabled: boolean}}>("/microapps/image-generation/enabled",
    routeHandler("Failed to update image generation", async request => {
      const enabled = (request.body as {enabled?: unknown} | null)?.enabled;
      if (typeof enabled !== "boolean") throw badRequest("Expected enabled boolean");
      if (!microAppProviderConfigsRepository.setImageEnabled(enabled)) throw notFound("Image provider not configured");
      return success({enabled}, "Image generation setting updated");
    }));

  app.get("/microapps/image-generation/readiness", async () => success(imageReadiness(), "Image configuration checked"));

  const providerParams = {
    type: "object",
    properties: { app: { type: "string", enum: ["tts", "image_generation"] } },
  };
  app.get<{ Params: { app: "image_generation" | "tts" } }>(
    "/microapps/provider-config/:app",
    { schema: { params: providerParams } },
    async (request) =>
      success(
        microAppProviderConfigsRepository.get(request.params.app),
        "Micro-app provider config loaded",
      ),
  );
  app.put<{
    Params: { app: "image_generation" | "tts" };
    Body: { kind: "volcengine" | "openai-compatible"; baseUrl: string; apiKey: string; modelId: string };
  }>("/microapps/provider-config/:app", { schema: { params: providerParams } }, routeHandler("Failed to save provider config", async (request) => {
    if (request.params.app === "image_generation" && request.body?.kind !== "openai-compatible") {
      throw badRequest("Only OpenAI Images is supported");
    }
    return success(
      microAppProviderConfigsRepository.upsert(request.params.app, request.body),
      "Micro-app provider config saved",
    );
  }));

  const ttsService = options.ttsService;
  if (!ttsService) {
    throw new Error(
      "microappsRoute requires ttsService to be injected from the server composition root.",
    );
  }
  const evolvingKnowledgeService = options.evolvingKnowledgeService;

  app.get(
    "/microapps/capabilities",
    routeHandler("Failed to load micro-app capabilities", async () =>
      success(microAppCapabilityService.list()),
    ),
  );

  app.put<{
    Params: { capability: "tts" };
    Body: { providerId: string };
  }>(
    "/microapps/capabilities/:capability",
    routeHandler("Failed to save micro-app capability", async (request) => {
      const params = request.params as { capability: "tts" };
      const body = request.body as {
        providerId: string;
      };
      if (params.capability !== "tts") {
        throw badRequest(`不支持的微应用能力：${params.capability}`);
      }
      return success(
        microAppCapabilityService.save({
          capabilityCode: params.capability,
          providerId: body.providerId as MicroAppProviderId,
        }),
        "Micro-app capability saved",
      );
    }),
  );

  await app.register(officeSuiteRoutes);
  await app.register(ttsRoutes, {
    ttsService,
  });

  if (evolvingKnowledgeService) {
    await app.register(evolvingKnowledgeRoutes, {
      service: evolvingKnowledgeService,
    });
  }
};

export default microappsRoute;
