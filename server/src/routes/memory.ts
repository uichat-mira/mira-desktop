import type { FastifyPluginAsync, FastifyReply, FastifyRequest, RouteGenericInterface } from "fastify";
import { z } from "zod";
import { consolidationTargets } from "@/memory/consolidation/destinations.js";
import { consolidationView, saveConsolidation } from "@/memory/consolidation/authority.js";
import { parseConsolidationChange, parseConsolidationPreview } from "@/memory/consolidation/schema.js";
import { requireAuth, verifyLocalBrowserProfileToken, verifyScheduleLogin } from "@/db/auth.db.js";
import { memoryModelView, saveMemoryModel } from "@/memory/retrieval/model.js";
import { errorResponse } from "@/utils/response.js";
import { memoryAllowed } from "@/memory/memory-access.js";
import { memoryService } from "@/memory/runtime.js";
import {
  MemoryChangeError,
  type MemoryChange,
  type MemoryKind,
  type MemoryTarget,
} from "@/memory/types.js";
import { errorEnvelope, idParamsSchema, successEnvelope } from "@/routes/schema-helpers.js";
import { success } from "@/utils/index.js";
import { badRequest, createRouteError, forbidden, notFound, routeHandler, sendRouteError } from "@/utils/route-errors.js";

const MEMORY_KIND_VALUES = ["preference", "fact", "decision", "constraint"] as const;

const memoryRecordSchema = {
  type: "object",
  required: ["id", "kind", "content", "origin", "createdAt", "updatedAt"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    kind: { type: "string", enum: MEMORY_KIND_VALUES },
    content: { type: "string" },
    origin: { type: "string", enum: ["conversation", "manual", "unknown"] },
    version: { type: "integer", minimum: 1 },
    createdAt: { type: "string", format: "date-time" },
    updatedAt: { type: "string", format: "date-time" },
  },
} as const;

const memoryOverviewSchema = {
  type: "object",
  required: ["enabled", "records"],
  additionalProperties: false,
  properties: {
    enabled: { type: "boolean" },
    autoRemember: { type: "boolean" },
    records: {
      type: "array",
      items: memoryRecordSchema,
    },
  },
} as const;

const memoryMutationBodySchema = {
  type: "object",
  required: ["kind", "content"],
  additionalProperties: false,
  properties: {
    kind: { type: "string", enum: MEMORY_KIND_VALUES },
    content: { type: "string", minLength: 4, maxLength: 500 },
  },
} as const;

// Versioned commands must reject forged provenance and unexpected fields, not
// silently strip them or coerce a boolean into a matching revision.
const identifier = z.string().min(1).max(128).regex(/^\S+$/);
const target = z
  .object({
    id: identifier,
    expectedVersion: z.number().int().safe().positive(),
  })
  .strict() satisfies z.ZodType<MemoryTarget>;
const value = {
  kind: z.enum(MEMORY_KIND_VALUES),
  content: z.string().trim().min(4).max(500),
};
const operation = { operationId: identifier };
const change = z.discriminatedUnion("action", [
  z.object({ ...operation, action: z.literal("create"), ...value }).strict(),
  target.extend({ ...operation, action: z.literal("replace"), ...value }),
  target.extend({
    ...operation, action: z.literal("forget"),
    expectedAffected: z.array(z.object({ id: identifier, version: z.number().int().positive() }).strict()).optional(),
  }),
  z.object({ ...operation, action: z.literal("undo"), receiptId: identifier }).strict(),
]) satisfies z.ZodType<MemoryChange>;

const memoryErrors = {
  invalid: [400, "Invalid memory change"],
  missing: [404, "Memory or receipt not found"],
  conflict: [409, "Memory change conflicts with the current version"],
  unavailable: [409, "Memory operation unavailable for this storage version"],
} as const;

const memoryHandler = <R extends RouteGenericInterface>(
  message: string,
  handler: (request: FastifyRequest<R>, reply: FastifyReply) => Promise<unknown>,
) =>
  routeHandler<R>(message, async (request, reply) => {
    try {
      return await handler(request, reply);
    } catch (error) {
      if (!(error instanceof MemoryChangeError)) throw error;
      const [statusCode, message] = memoryErrors[error.code];
      throw createRouteError({
        statusCode,
        code: `MEMORY_${error.code.toUpperCase()}`,
        message,
      });
    }
  });

const mutationResponses = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({
  200: successEnvelope({
    type: "object",
    properties,
    required,
    additionalProperties: false,
  }),
  400: errorEnvelope,
  404: errorEnvelope,
  409: errorEnvelope,
  500: errorEnvelope,
});

const memoryRoute: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", async (request) => {
    const user = request.authUser;
    const remote = request.remoteDevice || request.cloudRemoteCaller;
    if (
      !user ||
      !memoryAllowed({ userId: user.id, audience: remote ? "unknown" : "desktop" }, "manage")
    ) {
      throw forbidden("Memory management requires the local owner");
    }
  });

  function consolidationLogin(request: FastifyRequest) {
    const authorization = request.headers.authorization;
    const login = authorization?.startsWith("Bearer ") && verifyScheduleLogin(authorization.slice(7));
    if (!login || login.owner !== request.authUser!.id)
      throw forbidden("Memory consolidation requires the local owner");
    return login;
  }

  app.get("/memory/consolidation", memoryHandler("Read consolidation settings", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return success(consolidationView(consolidationLogin(request)));
  }));
  app.post("/memory/consolidation/preview", memoryHandler("Preview consolidation targets", async request => {
    const { owner } = consolidationLogin(request);
    return success(consolidationTargets(owner, parseConsolidationPreview(request.body)));
  }));
  app.put("/memory/consolidation", memoryHandler("Save consolidation settings", async request =>
    success(await saveConsolidation(consolidationLogin(request), parseConsolidationChange(request.body))),
  ));

  const requireOwnerLogin = async (request: FastifyRequest) => {
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ") || !verifyLocalBrowserProfileToken(header.slice(7))) {
      throw forbidden("Memory model settings require local login");
    }
  };
  app.get("/memory/embedding", { preHandler: requireOwnerLogin }, memoryHandler("Read memory model", async request =>
    success(memoryModelView(request.authUser!.id)),
  ));
  app.put("/memory/embedding", {
    preHandler: requireOwnerLogin,
    errorHandler(error, request, reply) {
      // JSON syntax errors can quote a credential. Do not log or echo input.
      if (error.code?.startsWith("FST_ERR_CTP_") || error instanceof SyntaxError) {
        return reply.code(400).send(errorResponse("Invalid memory settings", "INVALID_ARGUMENT"));
      }
      return sendRouteError(error, request, reply);
    },
  }, memoryHandler("Save memory model", async request =>
    success(saveMemoryModel(request.authUser!.id, request.body)),
  ));

  for (const command of ["open", "select", "once", "apply", "cancel", "confirm", "retry", "undo"] as const) {
    app.post("/memory/chat/" + command, memoryHandler("Memory chat action", async (request) => {
      const { handleMemoryAction } = await import("@/memory/chat-action.js");
      return success(await handleMemoryAction(request.authUser!.id, command, request.body));
    }));
  }

  app.post(
    "/memory/ask",
    memoryHandler("Ask about personal memory", async (request, reply) => {
      const input = z
        .object({ question: z.string().trim().min(1).max(180) })
        .strict()
        .safeParse(request.body);
      if (!input.success) throw badRequest("Invalid memory question");
      reply.header("Cache-Control", "no-store");
      const controller = new AbortController();
      const cancel = () => controller.abort();
      reply.raw.once("close", cancel);
      try {
        const { askMemory } = await import("@/memory/answer.js");
        return success(await askMemory(request.authUser!.id, input.data.question, controller.signal));
      } finally {
        reply.raw.off("close", cancel);
      }
    }),
  );

  app.post(
    "/memory/verify",
    memoryHandler("Verify personal memory sources", async (request) => {
      const input = z
        .object({
          revision: z.string().regex(/^[0-9a-f]{64}$/),
          sources: z
            .array(
              z
                .object({
                  id: identifier,
                  version: z.union([z.number().int().positive(), z.string().regex(/^[0-9a-f]{64}$/)]),
                  period: z.enum(["past", "current", "message"]),
                  source: z.discriminatedUnion("type", [
                    z.object({ type: z.literal("manual") }).strict(),
                    z
                      .object({
                        type: z.literal("conversation"),
                        threadId: identifier,
                        userMessageId: identifier,
                      })
                      .strict(),
                  ]),
                })
                .strict(),
            )
            .min(1)
            .max(8),
        })
        .strict()
        .safeParse(request.body);
      if (!input.success) throw badRequest("Invalid memory references");
      const { verifyEvidence } = await import("@/memory/recall.js");
      verifyEvidence(
        { scope: { userId: request.authUser!.id, audience: "desktop" } },
        input.data.revision,
        input.data.sources,
      );
      return success({ valid: true });
    }),
  );

  app.post(
    "/memory/preview",
    {
      schema: {
        tags: ["Memory"],
        summary: "Preview affected memory versions and source count",
        operationId: "previewMemoryChange",
        response: mutationResponses({
          id: { type: "string" },
          version: { type: "integer" },
          versions: { type: "array", items: { type: "integer" } },
          sourceCount: { type: "integer" },
          affected: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "version"],
              properties: { id: { type: "string" }, version: { type: "integer" } },
            },
          },
        }, ["id", "version", "versions", "sourceCount"]),
      },
    },
    memoryHandler("Failed to preview memory change", async (request) => {
      const input = target.safeParse(request.body);
      if (!input.success) throw badRequest("Invalid memory target");
      return success(await memoryService.preview(request.authUser!.id, input.data));
    }),
  );

  app.post(
    "/memory/changes",
    {
      schema: {
        tags: ["Memory"],
        summary: "Apply an idempotent memory change",
        operationId: "changeMemory",
        response: mutationResponses({
          receiptId: { type: "string" },
          operationId: { type: "string" },
          action: { type: "string", enum: ["create", "replace", "forget", "undo"] },
          id: { type: "string" },
          version: { type: "integer" },
          active: { type: "boolean" },
        }),
      },
    },
    memoryHandler("Failed to change memory", async (request) => {
      const input = change.safeParse(request.body);
      if (!input.success) throw badRequest("Invalid memory change");
      return success(await memoryService.change(request.authUser!.id, input.data));
    }),
  );

  app.get(
    "/memory",
    {
      schema: {
        tags: ["Memory"],
        summary: "Get user memory overview",
        operationId: "getMemoryOverview",
        response: {
          200: successEnvelope(memoryOverviewSchema),
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    memoryHandler("Failed to get memory overview", async (request) =>
      success(await memoryService.getOverview(request.authUser!.id)),
    ),
  );

  app.post("/memory/source", memoryHandler("Get memory source", async request => {
    const input = target.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid memory target");
    const { locate } = await import("@/memory/chat-action.js");
    const userId = request.authUser!.id;
    const source = locate({ userId }, memoryService.sourceRecord(userId, input.data));
    if (!source) throw notFound("Source unavailable");
    return success(source);
  }));

  app.post("/memory/upgrade", memoryHandler("Upgrade memory", async request => {
    if (!z.object({ confirm: z.literal(true) }).strict().safeParse(request.body).success)
      throw badRequest("Confirmation required");
    return success(await memoryService.upgradeProfile(request.authUser!.id));
  }));

  app.put("/memory/auto-remember", memoryHandler("Update memory preference", async request => {
    const input = z.object({ enabled: z.boolean() }).strict().safeParse(request.body);
    if (!input.success) throw badRequest("Invalid preference");
    return success(await memoryService.setAutoRemember(request.authUser!.id, input.data.enabled));
  }));

  app.put<{ Body: { enabled: boolean } }>(
    "/memory/settings",
    {
      schema: {
        tags: ["Memory"],
        summary: "Update user memory settings",
        operationId: "updateMemorySettings",
        body: {
          type: "object",
          required: ["enabled"],
          additionalProperties: false,
          properties: {
            enabled: { type: "boolean" },
          },
        },
        response: {
          200: successEnvelope(memoryOverviewSchema),
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    memoryHandler("Failed to update memory settings", async (request) =>
      success(
        await memoryService.setEnabled(request.authUser!.id, request.body.enabled),
        "Memory settings updated",
      ),
    ),
  );

  app.post<{ Body: { kind: MemoryKind; content: string } }>(
    "/memory",
    {
      schema: {
        tags: ["Memory"],
        summary: "Create a manual memory",
        operationId: "createManualMemory",
        body: memoryMutationBodySchema,
        response: {
          200: successEnvelope(memoryOverviewSchema),
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    memoryHandler("Failed to create memory", async (request) =>
      success(
        await memoryService.createManual(request.authUser!.id, request.body),
        "Memory created",
      ),
    ),
  );

  app.patch<{
    Params: { id: string };
    Body: { kind: MemoryKind; content: string };
  }>(
    "/memory/:id",
    {
      schema: {
        tags: ["Memory"],
        summary: "Update a memory",
        operationId: "updateManualMemory",
        params: idParamsSchema,
        body: memoryMutationBodySchema,
        response: {
          200: successEnvelope(memoryOverviewSchema),
          404: errorEnvelope,
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    memoryHandler("Failed to update memory", async (request) => {
      const overview = await memoryService.updateManual(
        request.authUser!.id,
        request.params.id,
        request.body,
      );
      if (!overview) throw notFound("Memory not found");
      return success(overview, "Memory updated");
    }),
  );

  app.delete<{ Params: { id: string } }>(
    "/memory/:id",
    {
      schema: {
        tags: ["Memory"],
        summary: "Delete a memory",
        operationId: "deleteManualMemory",
        params: idParamsSchema,
        response: {
          200: successEnvelope(memoryOverviewSchema),
          404: errorEnvelope,
          409: errorEnvelope,
          500: errorEnvelope,
        },
      },
    },
    memoryHandler("Failed to delete memory", async (request) => {
      const overview = await memoryService.deleteManual(
        request.authUser!.id,
        request.params.id,
      );
      if (!overview) throw notFound("Memory not found");
      return success(overview, "Memory deleted");
    }),
  );
};

export default memoryRoute;
