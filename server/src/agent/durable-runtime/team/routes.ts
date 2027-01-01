import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { threadRepository } from "@/db/repositories/thread.repository";
import { success } from "@/utils";
import { forbidden, notFound, routeHandler } from "@/utils/route-errors";
import { prepareEventStreamReply } from "@/routes/proxy-provider/stream-protocol";
import { hasActiveDurableChat } from "../chat-transport";
import type { TeamControl } from "@ui-chat-mira/core";
import { changeTeam, recoverTeams } from "./host";
import { markPresented, observeTeam, reports } from "./store";

function owner(request: FastifyRequest, thread: string) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller)
    throw forbidden("Local chat only");
  const user = request.authUser.id;
  const chat = threadRepository.findById(thread, user);
  if (!chat || chat.temporary) throw notFound("Chat unavailable");
  return user;
}

export function registerTeamRoutes(app: FastifyInstance) {
  const base = "/threads/:threadId/team-reports";
  app.get<{ Params: { threadId: string } }>(
    base,
    routeHandler("读取协作报告失败", async (request, reply) => {
      const { threadId } = request.params as { threadId: string };
      const user = owner(request, threadId);
      reply.header("Cache-Control", "no-store");
      recoverTeams(user);
      return success({ threadId, reports: reports(user, threadId) });
    }),
  );
  app.post<{ Params: { threadId: string; id: string }; Body: TeamControl }>(
    base + "/:id/control",
    {
      schema: {
        body: {
          type: "object",
          required: ["action", "revision"],
          additionalProperties: false,
          properties: {
            action: {
              type: "string",
              enum: ["stop", "resume", "reply", "retry"],
            },
            revision: { type: "integer", minimum: 0 },
            memberId: { type: "string", minLength: 1, maxLength: 128 },
            text: { type: "string", minLength: 1, maxLength: 4000 },
          },
        },
      },
    },
    routeHandler("变更团队工作失败", async (request) => {
      const { threadId, id } = request.params;
      const user = owner(request, threadId);
      return success({ report: changeTeam(user, threadId, id, request.body) });
    }),
  );
  app.post<{
    Params: { threadId: string; id: string };
    Body: { after: string; revision?: number };
  }>(
    base + "/:id/presented",
    {
      schema: {
        body: {
          type: "object",
          required: ["after"],
          additionalProperties: false,
          properties: {
            revision: { type: "integer", minimum: 0 },
            after: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
      },
    },
    routeHandler("保存报告位置失败", async (request) => {
      const { threadId, id } = request.params;
      const user = owner(request, threadId);
      if (!hasActiveDurableChat(threadId, user))
        markPresented(
          user,
          threadId,
          id,
          request.body.after,
          request.body.revision,
        );
      return success({
        after:
          reports(user, threadId).find(
            (r) =>
              r.id === id && (r.revision ?? 0) === (request.body.revision ?? 0),
          )?.deliveredAfter ?? null,
      });
    }),
  );
  // Only invalidations travel over SSE. Reconnect always reads the committed snapshot.
  app.get<{ Params: { threadId: string } }>(
    base + "/events",
    routeHandler("观察协作报告失败", async (request, reply) => {
      const { threadId } = request.params as { threadId: string };
      const user = owner(request, threadId);
      const stream = new Readable({ read() {} });
      const wake = () => {
        if (!stream.destroyed && !stream.readableLength)
          stream.push("data: {}\n\n");
      };
      const off = observeTeam(user, threadId, wake);
      const ping = setInterval(() => {
        if (!stream.readableLength) stream.push(": keepalive\n\n");
      }, 25_000);
      ping.unref();
      stream.once("close", () => {
        off();
        clearInterval(ping);
      });
      reply.raw.once("close", () => stream.destroy());
      prepareEventStreamReply(reply);
      reply.raw.setHeader("Cache-Control", "no-store, no-transform");
      wake();
      return reply.send(stream);
    }),
  );
}
