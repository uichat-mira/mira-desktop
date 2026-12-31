import type { FastifyInstance, FastifyRequest } from "fastify";
import { belongsToForgeChat, forgeScope } from "@ui-chat-mira/core";
import { success } from "@/utils/index.js";
import { notFound, routeHandler } from "@/utils/route-errors.js";
import type { ForgeRouteService } from "./service.js";
import { threadRepository } from "@/db/repositories/thread.repository";
import { sendChatTurn, ownedThread, type Dispatch } from "../chat";
import { MAIN_THREAD_ADAPTERS } from "../main-thread/domain";
import { handoffProperties } from "@/agent/team-context";

type Params = { threadId: string };
const security = [{ bearerAuth: [] }];
const id = { type: "string", minLength: 1 };
const threadParams = {
  type: "object",
  required: ["threadId"],
  properties: { threadId: id },
};

function chatOwner(request: FastifyRequest<{ Params: Params }>) {
  const userId = request.authUser!.id;
  const { threadId } = request.params;
  const check = () => {
    const thread = threadRepository.findById(threadId, userId);
    if (
      !thread ||
      thread.temporary ||
      request.remoteDevice ||
      request.cloudRemoteCaller
    )
      throw notFound("Chat unavailable.");
  };
  check();
  return { threadId, userId, check };
}

export function registerChatRoutes(
  app: FastifyInstance,
  useService: () => Promise<ForgeRouteService>,
) {
  app.get<{ Params: Params }>(
    "/forge/chat/:threadId/threads",
    { schema: { tags: ["Tools"], security, params: threadParams } },
    routeHandler("Failed to list chat sessions", async (request) => {
      const owner = chatOwner(request);
      const scope = forgeScope(owner.userId, owner.threadId);
      const threads = await (await useService()).mainThread.listThreads();
      return success(
        threads.filter((thread) => belongsToForgeChat(scope, thread.id)),
      );
    }),
  );
  app.get<{ Params: Params & { id: string } }>(
    "/forge/chat/:threadId/threads/:id",
    {
      schema: {
        tags: ["Tools"],
        security,
        params: {
          type: "object",
          required: ["threadId", "id"],
          properties: { threadId: id, id },
        },
      },
    },
    routeHandler("Failed to read chat session", async (request) => {
      const owner = chatOwner(request);
      return success(
        await ownedThread(await useService(), owner, request.params.id),
      );
    }),
  );
  app.post<{ Params: { threadId: string }; Body: Dispatch }>(
    "/forge/chat/:threadId/messages",
    {
      schema: {
        tags: ["Tools"],
        security,
        params: threadParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["adapter", "message"],
          properties: {
            adapter: { type: "string", enum: [...MAIN_THREAD_ADAPTERS] },
            message: { type: "string", minLength: 1, maxLength: 16384 },
            threadId: { type: "string", minLength: 1 },
            ...handoffProperties,
          },
        },
      },
    },
    routeHandler("Failed to consult CLI", async (request) => {
      const owner = chatOwner(request);
      return success(
        await sendChatTurn(await useService(), owner, request.body),
      );
    }),
  );
}
