import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { errorResponse, success } from "@/utils/response.js";
import { createRouteError, sendRouteError, unauthorized } from "@/utils/route-errors.js";
import { atlasErrorStatus, safeAtlasError, type AtlasAdminService } from "./admin-service.js";

const MAX_IMPORT_BODY_BYTES = 16 * 1024 * 1024;

async function requireLocal(request: FastifyRequest) {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ") || !verifyLocalBrowserProfileToken(header.slice(7))) {
    throw unauthorized("Atlas management requires a fresh local Mira login");
  }
}

async function safe<T>(fn: () => T | Promise<T>) {
  try {
    return success(await fn());
  } catch (error) {
    const { code, message } = safeAtlasError(error);
    throw createRouteError({ statusCode: atlasErrorStatus(code), code, message });
  }
}

function queryParams(query: unknown): Record<string, unknown> {
  if (query && typeof query === "object" && !Array.isArray(query)) return query as Record<string, unknown>;
  return {};
}

function queryText(query: unknown, key: string): string | undefined {
  const value = queryParams(query)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function queryFlag(query: unknown, key: string): boolean {
  const value = queryParams(query)[key];
  return value === true || value === "true" || value === "1";
}

export async function registerAtlasAdminRoutes(app: FastifyInstance, admin: AtlasAdminService) {
  // Parse failures can echo fragments of content-bearing bodies. Keep those
  // diagnostics outside the generic error logger and response.
  const errorHandler = (err: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    if (err.code?.startsWith("FST_ERR_CTP_") || err instanceof SyntaxError) {
      const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 400;
      request.log.warn({ statusCode: status }, "Invalid Atlas management request body");
      return reply.code(status).send(errorResponse("Invalid Atlas management request body", "INVALID_ARGUMENT"));
    }
    return sendRouteError(err, request, reply);
  };
  const options = { preHandler: requireLocal, errorHandler };

  app.get("/atlas/collections", options, () => safe(() => admin.listCollections()));
  app.post<{ Body: unknown }>("/atlas/collections", options, (request) =>
    safe(() => admin.createCollection(request.body)),
  );
  app.patch<{ Params: { id: string }; Body: unknown }>("/atlas/collections/:id", options, (request) =>
    safe(() => admin.updateCollection(request.params.id, request.body)),
  );
  app.post<{ Params: { id: string } }>("/atlas/collections/:id/enable", options, (request) =>
    safe(() => admin.setCollectionEnabled(request.params.id, true)),
  );
  app.post<{ Params: { id: string } }>("/atlas/collections/:id/disable", options, (request) =>
    safe(() => admin.setCollectionEnabled(request.params.id, false)),
  );
  app.delete<{ Params: { id: string } }>("/atlas/collections/:id", options, (request) =>
    safe(() => admin.deleteCollection(request.params.id)),
  );

  app.get("/atlas/documents", options, (request) =>
    safe(() =>
      admin.listDocuments({
        collectionId: queryText(request.query, "collectionId"),
        includeDeleted: queryFlag(request.query, "includeDeleted"),
        q: queryText(request.query, "q"),
        indexStatus: queryText(request.query, "indexStatus"),
        limit: queryText(request.query, "limit"),
        cursor: queryText(request.query, "cursor"),
      }),
    ),
  );
  app.post<{ Body: unknown }>("/atlas/documents/import", { ...options, bodyLimit: MAX_IMPORT_BODY_BYTES }, (request) =>
    safe(() => admin.importDocuments(request.body)),
  );
  app.get<{ Params: { id: string } }>("/atlas/documents/:id", options, (request) =>
    safe(() => admin.documentDetail(request.params.id)),
  );
  app.get<{ Params: { id: string; version: string } }>(
    "/atlas/documents/:id/versions/:version",
    options,
    (request) => safe(() => admin.documentVersion(request.params.id, Number(request.params.version))),
  );
  app.patch<{ Params: { id: string }; Body: unknown }>("/atlas/documents/:id", { ...options, bodyLimit: MAX_IMPORT_BODY_BYTES }, (request) =>
    safe(() => admin.editDocument(request.params.id, request.body)),
  );
  app.post<{ Params: { id: string } }>("/atlas/documents/:id/enable", options, (request) =>
    safe(() => admin.setDocumentEnabled(request.params.id, true)),
  );
  app.post<{ Params: { id: string } }>("/atlas/documents/:id/disable", options, (request) =>
    safe(() => admin.setDocumentEnabled(request.params.id, false)),
  );
  app.delete<{ Params: { id: string } }>("/atlas/documents/:id", options, (request) =>
    safe(() => admin.deleteDocument(request.params.id)),
  );

  app.post<{ Body: unknown }>("/atlas/search", options, (request) => safe(() => admin.search(request.body)));
  app.post<{ Body: unknown }>("/atlas/read", options, (request) => safe(() => admin.read(request.body)));

  app.get("/atlas/retrieval", options, () => safe(() => admin.getRetrievalPolicy()));
  app.put<{ Body: unknown }>("/atlas/retrieval", { ...options, bodyLimit: 16384 }, (request) =>
    safe(() => admin.saveRetrievalPolicy(request.body)),
  );
  app.post("/atlas/retrieval/reset", options, () => safe(() => admin.resetRetrievalPolicy()));

  app.get("/atlas/index", options, () => safe(() => admin.indexStatus()));
  app.get("/atlas/index/jobs", options, (request) =>
    safe(() => admin.jobs(queryText(request.query, "status"))),
  );
  app.post("/atlas/index/rebuild", options, () => safe(() => admin.rebuild()));
  app.post("/atlas/index/resume", options, () => safe(() => admin.resume()));
  app.post("/atlas/index/cancel", options, () => safe(() => admin.cancel()));
  app.post<{ Params: { id: string } }>("/atlas/index/jobs/:id/retry", options, (request) =>
    safe(() => admin.retry(request.params.id)),
  );
}
