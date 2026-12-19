import type { FastifyInstance, FastifyRequest, FastifyError, FastifyReply } from "fastify";
import { AtlasError } from "@ui-chat-mira/atlas";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { errorResponse, success } from "@/utils/response.js";
import { createRouteError, sendRouteError, unauthorized } from "@/utils/route-errors.js";
import type { createAtlasBuiltin } from "./builtin.js";
import type { AtlasModelSettings } from "./model-config.js";

async function requireLocal(request: FastifyRequest) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ") || !verifyLocalBrowserProfileToken(header.slice(7))) {
    throw unauthorized("Atlas settings require a fresh local Mira login");
  }
}

async function safe<T>(fn: () => T | Promise<T>) {
  try { return success(await fn()); }
  catch (error) {
    const code = error instanceof AtlasError ? error.code : "INTERNAL";
    const messages: Record<string, string> = {
      INVALID_ARGUMENT: "Invalid Atlas model configuration",
      CONFLICT: "Atlas model settings busy",
      EMBEDDING_NOT_CONFIGURED: "Atlas model or secure settings unavailable",
      EMBEDDING_FAILED: "Atlas model connection test failed",
    };
    throw createRouteError({
      statusCode: code === "INVALID_ARGUMENT" ? 400 : code === "CONFLICT" ? 409 : code === "EMBEDDING_FAILED" ? 502 : code === "EMBEDDING_NOT_CONFIGURED" ? 503 : 500,
      code, message: messages[code] ?? "Atlas settings operation failed",
    });
  }
}

export async function registerAtlasModelRoutes(app: FastifyInstance, settings: AtlasModelSettings, builtin?: ReturnType<typeof createAtlasBuiltin>) {
  // Parse failures can echo fragments of the credential-bearing body. Keep
  // those diagnostics outside the generic error logger and response.
  const errorHandler = (err: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (err.code?.startsWith("FST_ERR_CTP_") || err instanceof SyntaxError) {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 400;
      request.log.warn({ statusCode: status }, "Invalid Atlas settings request body");
      return reply.code(status).send(errorResponse("Invalid Atlas settings request body", "INVALID_ARGUMENT"));
    }
    return sendRouteError(err, request, reply);
  };
  const options = { preHandler: requireLocal, errorHandler };
  if (builtin) {
    const profile = (request: FastifyRequest) => {
      const id = verifyLocalBrowserProfileToken(request.headers.authorization!.slice(7));
      if (!id) throw unauthorized("Atlas requires local login");
      return id;
    };
    app.get("/atlas/agent", options, request => safe(() => builtin.view(profile(request))));
    app.post("/atlas/agent/check", options, request => safe(() => builtin.update(profile(request))));
    app.put<{ Body: { agentEnabled: boolean } }>("/atlas/agent", options, request => safe(() => {
      if (typeof request.body?.agentEnabled !== "boolean") throw new AtlasError("INVALID_ARGUMENT", "Expected agentEnabled");
      return builtin.update(profile(request), request.body.agentEnabled);
    }));
  }
  app.get("/atlas/model", options, () => safe(() => settings.view()));
  app.put<{ Body: unknown }>("/atlas/model", { ...options, bodyLimit: 16384 }, request => safe(() => settings.save(request.body)));
  app.post("/atlas/model/test", options, () => safe(() => settings.testConnection()));
}
