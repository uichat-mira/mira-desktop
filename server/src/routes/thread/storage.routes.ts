import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { categories } from "@/services/storage-inventory.js";
import { executeStorage, previewStorage } from "@/services/storage-cleanup.js";
import { success } from "@/utils/index.js";
import { badRequest, forbidden, routeHandler } from "@/utils/route-errors.js";
import { errorEnvelope, successEnvelope } from "@/routes/schema-helpers.js";

const preview = z.union([
  z.object({
    categories: z.array(z.enum(categories)).max(categories.length)
      .refine(items => new Set(items).size === items.length),
    olderThanDays: z.union([z.literal(0), z.literal(30), z.literal(90), z.literal(180)]),
  }).strict(),
  z.object({ retryToken: z.string().uuid() }).strict(),
]);
const execute = z.object({ token: z.string().uuid() }).strict();
const count = { type: "integer", minimum: 0 };
const key = { type: "string" };
const summary = { type: "object", required: ["count", "bytes", "protectedCount"],
  properties: { count, bytes: count, protectedCount: count } };
const schema = (operationId: string, properties: Record<string, unknown>) => ({
  tags: ["Thread"], operationId,
  response: {
    200: successEnvelope({ type: "object", properties }),
    400: errorEnvelope, 403: errorEnvelope, 409: errorEnvelope, 500: errorEnvelope,
  },
});

function localUser(request: FastifyRequest) {
  if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local storage management only");
  return request.authUser!.id;
}

export function registerStorageRoutes(app: FastifyInstance) {
  // Storage requests must not append to the logs being previewed.
  app.post("/threads/cleanup/preview", {
    logLevel: "silent",
    schema: schema("previewStorage", {
      token: key, selectedCount: count, estimatedBytes: count, protectedCount: count,
      categories: { type: "object", properties: Object.fromEntries(categories.map(id => [id, summary])) },
    }),
  }, routeHandler("Storage preview failed", async request => {
    const id = localUser(request);
    const data = preview.safeParse(request.body);
    if (!data.success) throw badRequest("Invalid storage selection");
    return success(await previewStorage(id, data.data));
  }));
  app.post("/threads/cleanup/execute", {
    logLevel: "silent",
    schema: schema("executeStorage", {
      cleaned: count, skipped: count, failed: count, releasedBytes: count,
      deletedThreads: count, deletedMessages: count, retryToken: key,
    }),
  }, routeHandler("Storage cleanup failed", async request => {
    const id = localUser(request);
    const data = execute.safeParse(request.body);
    if (!data.success) throw badRequest("Invalid storage confirmation");
    return success(await executeStorage(id, data.data.token));
  }));

  // Keep the reserved literal out of DELETE /threads/:id, including for old clients.
  app.delete("/threads/history", { schema: { response: { 410: errorEnvelope } } }, async (_request, reply) =>
    reply.code(410).send({ success: false, code: "STORAGE_PREVIEW_REQUIRED",
      message: "Preview cleanup before confirming", timestamp: new Date().toISOString() }));
}
