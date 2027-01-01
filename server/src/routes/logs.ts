import type { FastifyPluginAsync } from "fastify";
import { Readable } from "node:stream";
import { success } from "@/utils/index.js";
import { logFilesService } from "@/services/log-files.service.js";
import {
  buildRuntimeLogSnapshotEvent,
  logStreamService,
} from "@/services/log-stream.service.js";
import { errorEnvelope, successEnvelope } from "@/routes/schema-helpers.js";
import { routeHandler } from "@/utils/route-errors.js";

const DEFAULT_LOG_STREAM_LIMIT = 100;

const logsRoute: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { limit?: number } }>(
    "/logs/stream",
    {
      schema: {
        tags: ["System"],
        summary: "Stream backend runtime logs",
        operationId: "streamBackendLogs",
        querystring: {
          type: "object",
          properties: {
            limit: {
              type: "integer",
              minimum: 1,
              maximum: DEFAULT_LOG_STREAM_LIMIT,
            },
          },
        },
      },
    },
    routeHandler("Failed to stream backend logs", async (request, reply) => {
      reply
        .header("Content-Type", "text/event-stream")
        .header("Cache-Control", "no-cache, no-transform")
        .header("Connection", "keep-alive");

      const stream = Readable.from(
        (async function* () {
          if (reply.raw.destroyed) return;
          const queue: string[] = [];
          let wake: (() => void) | undefined;
          let closed = false;
          const unsubscribe = logStreamService.subscribe((event) => {
            queue.push(`data: ${JSON.stringify(event)}\n\n`);
            wake?.();
          });

          // Destroying a Readable cannot interrupt a generator awaiting its next log.
          const close = () => {
            if (closed) return;
            closed = true;
            unsubscribe();
            wake?.();
          };
          reply.raw.once("close", close);

          try {
            const snapshot = await buildRuntimeLogSnapshotEvent(
              request.query.limit ?? DEFAULT_LOG_STREAM_LIMIT,
            );
            if (closed) return;
            yield `data: ${JSON.stringify(snapshot)}\n\n`;
            while (!closed) {
              if (queue.length) {
                yield queue.shift()!;
              } else {
                await new Promise<void>((resolve) => { wake = resolve; });
                wake = undefined;
              }
            }
          } finally {
            reply.raw.off("close", close);
            close();
          }
        })(),
      );

      return reply.send(stream);
    }),
  );

  app.get(
    "/logs/export",
    {
      schema: {
        tags: ["System"],
        summary: "Export backend logs as a zip archive",
        operationId: "exportBackendLogs",
      },
    },
    routeHandler("Failed to export backend logs", async (_request, reply) => {
      const archive = await logFilesService.exportLogsArchive();
      return reply
        .header("Content-Type", "application/zip")
        .header(
          "Content-Disposition",
          `attachment; filename="${archive.fileName}"`,
        )
        .send(archive.buffer);
    }),
  );

  app.delete(
    "/logs",
    {
      schema: {
        tags: ["System"],
        summary: "Clear backend log files",
        operationId: "clearBackendLogs",
        response: {
          200: successEnvelope({
            type: "object",
            required: ["directory", "clearedFiles"],
            properties: {
              directory: { type: "string" },
              clearedFiles: {
                type: "array",
                items: {
                  type: "object",
                  required: ["name", "previousSize"],
                  properties: {
                    name: { type: "string" },
                    previousSize: { type: "number" },
                  },
                },
              },
            },
          }),
          500: errorEnvelope,
        },
      },
    },
    routeHandler("Failed to clear backend logs", async () => {
      const result = await logFilesService.clearLogs();
      return success(result, "Backend logs cleared");
    }),
  );
};

export default logsRoute;
