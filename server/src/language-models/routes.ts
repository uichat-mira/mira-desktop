import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { languageModelProtocols } from "@ui-chat-mira/core/language-models";
import { resolutionSchema } from "./config.js";
import { listTemplates, resolveCatalog } from "./model-metadata.js";
import { languageModelProviders, agentLanguageModelBindings } from "./repository.js";
import { discoverLanguageModels, testLanguageModel } from "./provider-operations.js";
import { errorResponse, success } from "@/utils/response.js";
import { badRequest, forbidden, routeHandler, sendRouteError, unauthorized } from "@/utils/route-errors.js";

const path = "/language-models/providers";
function owner(request: FastifyRequest) {
  if (!request.authUser) throw unauthorized("Local login required");
  if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local language model settings only");
  return request.authUser.id;
}
const languageModelRoutes: FastifyPluginAsync = async app => {
  // A malformed credential-bearing JSON body must not enter generic diagnostics.
  app.setErrorHandler((error, request, reply) => {
    if (error.code?.startsWith("FST_ERR_CTP_") || error instanceof SyntaxError) {
      const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 400;
      return reply.code(status).send(errorResponse("Invalid language model settings request", "VALIDATION_ERROR"));
    }
    return sendRouteError(error, request, reply);
  });
  app.get("/language-models/bindings", routeHandler("Could not load agent language model bindings", request => success(agentLanguageModelBindings.get(owner(request)))));
  app.put<{ Params: { role: string }; Body: unknown }>("/language-models/bindings/:role", routeHandler<{ Params: { role: string }; Body: unknown }>("Could not update agent language model binding", request => success(agentLanguageModelBindings.set(owner(request), request.params.role, request.body))));
  app.get("/language-models/templates", routeHandler("Could not load Pi templates", request => {
    owner(request);
    return success(Object.fromEntries(languageModelProtocols.map(protocol => [protocol, listTemplates(protocol)])));
  }));
  app.get(path, routeHandler<{Querystring:{resolved?:string}}>("Could not list language model providers", request => {
    const providers = languageModelProviders.list(owner(request));
    return success(request.query.resolved === "1" ? providers.map(provider => ({...provider,resolved:resolveCatalog(provider)})) : providers);
  }));
  app.post("/language-models/resolve", routeHandler("Could not resolve model capabilities", request => {
    owner(request);
    const input = resolutionSchema.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid model capability preview");
    return success(resolveCatalog(input.data));
  }));
  app.post<{ Body: unknown }>(path, routeHandler("Could not create language model provider", request => success(languageModelProviders.create(owner(request), request.body))));
  app.put<{ Params: { id: string }; Body: unknown }>(`${path}/:id`, routeHandler<{ Params: { id: string }; Body: unknown }>("Could not update language model provider", request => success(languageModelProviders.update(owner(request), request.params.id, request.body))));
  app.post<{ Params: { id: string } }>(`${path}/:id/discover`, routeHandler<{ Params: { id: string } }>("Could not discover language models", async request => {
    return success(await discoverLanguageModels(owner(request), request.params.id));
  }));
  app.post<{ Params: { id: string }; Body: { modelId?: unknown } }>(`${path}/:id/test`, routeHandler<{ Params: { id: string }; Body: { modelId?: unknown } }>("Could not test language model", async request => {
    return success(await testLanguageModel(owner(request), request.params.id, request.body?.modelId));
  }));
  app.post<{ Params: { id: string }; Body: { modelId?: unknown } }>(`${path}/:id/test-vision`, routeHandler<{ Params: { id: string }; Body: { modelId?: unknown } }>("Could not test vision", async request => {
    return success(await testLanguageModel(owner(request), request.params.id, request.body?.modelId, {vision:true}));
  }));
  app.delete<{ Params: { id: string } }>(`${path}/:id`, routeHandler<{ Params: { id: string } }>("Could not delete language model provider", request => {
    languageModelProviders.remove(owner(request), request.params.id);
    return success({ deleted: true });
  }));
};
export default languageModelRoutes;
