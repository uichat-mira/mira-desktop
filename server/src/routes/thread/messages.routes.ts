import type { FastifyInstance } from "fastify";
import { MAX_MESSAGE_CONTENT_LENGTH } from "@/constants/domain.js";
import { threadService } from "@/services/thread.service";
import {
  success,
  THREAD_NOT_FOUND_MESSAGE,
} from "@/utils/index.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { badRequest, createRouteError, notFound, routeHandler } from "@/utils/route-errors.js";
import { clientMetadata, remoteMessage, isThreadAccessError } from "./access.js";
import { threadRouteSchemas } from "./schemas.js";
import type { CreateMessageBody } from "./types.js";

export const registerThreadMessageRoutes = async (app: FastifyInstance) => {
  app.get<{ Params: { id: string } }>(
    "/threads/:id/messages",
    { schema: threadRouteSchemas.getMessages },
    routeHandler("Failed to get messages", async (request) => {
      try {
        const userId = request.authUser!.id;
        const messages=threadService.getMessages(request.params.id, userId);
        return success(request.remoteDevice||request.cloudRemoteCaller ? messages.map(remoteMessage) : messages);
      } catch (err) {
        if (isThreadAccessError(err)) {
          throw notFound(THREAD_NOT_FOUND_MESSAGE, { cause: err });
        }
        throw err;
      }
    }),
  );

  app.post<{ Params: { id: string }; Body: CreateMessageBody }>(
    "/threads/:id/messages",
    { schema: threadRouteSchemas.createMessage },
    routeHandler("Failed to create message", async (request) => {
      if (request.body.content.length > MAX_MESSAGE_CONTENT_LENGTH) {
        throw badRequest(
          `Message content exceeds maximum length of ${MAX_MESSAGE_CONTENT_LENGTH} characters`,
        );
      }

      const userId = request.authUser!.id;
      // An edit/retry can truncate the assistant binding before /proxy/chat
      // rejects the second send. Protect the original turn at the first write.
      if (agentRunRepository.findUnsettledDurableRun(request.params.id, userId)) {
        throw createRouteError({ statusCode: 409, code: "AGENT_RUN_ACTIVE",
          message: "当前对话仍有未完成的任务，请先恢复或停止该任务。" });
      }
      const input = request.body;
      const prior = input.id ? threadService.getMessageById(input.id, userId) : null;
      const existing = prior?.threadId === request.params.id && input.role === "assistant" ? prior.metadata : undefined;
      const result = threadService.createMessage(request.params.id, userId, {
        ...input, metadata: clientMetadata(input.metadata ?? {}, existing),
      });
      return success(request.remoteDevice||request.cloudRemoteCaller ? remoteMessage(result) : result, "Message created");
    }),
  );

  app.delete<{ Params: { id: string } }>(
    "/messages/:id",
    { schema: threadRouteSchemas.deleteMessage },
    routeHandler("Failed to delete message", async (request) => {
      const userId = request.authUser!.id;
      const deleted = threadService.deleteMessage(request.params.id, userId);
      if (!deleted) {
        throw notFound("Message not found");
      }
      return success({ deleted: true }, "Message deleted");
    }),
  );

  app.patch<{
    Params: { id: string; messageId: string };
    Body: { metadata: Record<string, unknown> };
  }>(
    "/threads/:id/messages/:messageId/metadata",
    { schema: threadRouteSchemas.updateMessageMetadata },
    routeHandler("Failed to update message metadata", async (request) => {
      const existing = threadService.getMessageById(request.params.messageId, request.authUser!.id);
      if (!existing || existing.threadId !== request.params.id) throw notFound("Message not found");
      const result = threadService.updateMessageMetadata(
        request.params.id,
        request.params.messageId,
        request.authUser!.id,
        clientMetadata(request.body.metadata, existing.metadata),
      );
      if (!result) throw notFound("Message not found");
      return success(request.remoteDevice||request.cloudRemoteCaller ? remoteMessage(result) : result, "Message metadata updated");
    }),
  );
};
