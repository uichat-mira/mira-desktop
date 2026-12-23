import { utilityModel } from "@/language-models/utility-model.js";
import { createAssistantTextStream } from "@/services/chat-stream-events.js";
import type { FastifyInstance } from "fastify";
import { PUBLIC_API_ROUTES } from "@/config/public-api.js";
import { submitHostChat } from "./host-chat.js";
import { normalizeProxyChatMessages } from "@/services/provider-proxy.message-protocol.js";
import { handleValidationError } from "@/utils/index.js";
import { badRequest, routeHandler } from "@/utils/route-errors.js";
import { proxyProviderRouteSchemas } from "./schemas.js";
import { prepareEventStreamReply } from "./stream-protocol.js";
import type {
  ChatMessagesBody,
  ProviderChatBody,
  ProviderChatParams,
} from "./types.js";

export const registerProxyProviderChatRoutes = async (
  app: FastifyInstance,
) => {
  const taskDefaultChatRoute = PUBLIC_API_ROUTES.taskDefaultChat;
  const providerChatRoute = PUBLIC_API_ROUTES.providerChat;

  app.post<{ Body: ChatMessagesBody }>(
    taskDefaultChatRoute.path,
    {
      attachValidation: true,
      schema: proxyProviderRouteSchemas.taskDefaultChat,
    },
    routeHandler("Task chat failed", async (request, reply) => {
      const validationResponse = handleValidationError(request, reply);
      if (validationResponse) {
        return validationResponse;
      }

      const messages = normalizeProxyChatMessages(request.body.messages);

      if (messages.length === 0) {
        throw badRequest("No valid task messages provided");
      }

      prepareEventStreamReply(reply);

      if(!request.authUser)throw badRequest("Authenticated model owner is required");
      return reply.send(createAssistantTextStream(()=>utilityModel.streamText(request.authUser!.id,messages,{maxTokens:4096}),{includeStartStep:true}));
    }),
  );

  app.post<{
    Params: ProviderChatParams;
    Body: ProviderChatBody;
  }>(
    providerChatRoute.path,
    {
      attachValidation: true,
      schema: proxyProviderRouteSchemas.providerChat,
    },
    routeHandler("Provider chat failed", async (request, reply) => {
      const validationResponse = handleValidationError(request, reply);
      if (validationResponse) {
        return validationResponse;
      }

      const header = request.headers.authorization;
      const started = await submitHostChat({
        userId: request.authUser?.id,
        provider: request.params.provider,
        body: request.body,
        isRemoteCaller: Boolean(request.remoteDevice || request.cloudRemoteCaller),
        localBrowserToken: header?.startsWith("Bearer ") ? header.slice(7) : undefined,
      });
      prepareEventStreamReply(reply);
      reply.header("x-mira-agent-runtime","durable");
      return reply.send(started.stream);
    }),
  );
};
