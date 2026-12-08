import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { PUBLIC_API_ROUTES } from "@/config/public-api.js";
import { getHarnessEnvironmentSnapshot } from "@/harness/environment.js";
import { threadService } from "@/services/thread.service.js";
import {
  roleService,
  type RoleLlmProfileResponse,
} from "@/services/role.service.js";
import { threadRequestContextNode } from "@/services/shared-nodes/thread-request-context.node.js";
import type { RequestContextExecutionNode } from "@/services/shared-nodes/thread-request-context.types.js";
import { assistantExecutionNodeChunk } from "@/services/chat-stream-events.js";
import {
  type ProxyProviderParam,
  providerProxyService,
} from "@/services/provider-proxy.service/index.js";
import {
  normalizeProxyChatMessages,
  getNormalizedMessageText,
  type NormalizedChatMessage,
  type ProxyChatMessageInput,
} from "@/services/provider-proxy.message-protocol.js";
import {
  handleValidationError,
} from "@/utils/index.js";
import { badRequest, createRouteError, routeHandler } from "@/utils/route-errors.js";
import { createRagAssistantStream, toRagInput } from "./rag-thread.js";
import { proxyProviderRouteSchemas } from "./schemas.js";
import {
  prepareDataStreamReply,
  prepareEventStreamReply,
} from "./stream-protocol.js";
import { executeDefaultChatToolLoop } from "./chat-tool-loop.js";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { durableChatEnabled, hasActiveDurableChat, startDurableChat } from "@/agent/durable-runtime/chat-transport";
import { createAndRunAgent } from "@/agent/index.js";
import { withLocalChujieAuthority } from "@/services/chujie-observation.service.js";
import {
  getFallbackThreadTitle,
  generateThreadTitleFromMessages,
  getLatestUserTitleSeed,
  persistAssistantMessage,
  persistVisibleUserMessage,
  shouldGenerateTitle,
} from "./message-persistence.js";
import { resolveChatToolSurface } from "./chat-tool-surface.js";
import type {
  ChatMessagesBody,
  ProviderChatBody,
  ProviderChatParams,
} from "./types.js";

export const shouldUseThreadRag = (input: {
  knowledgeBaseId: string | null | undefined;
  ragInput: ReturnType<typeof toRagInput>;
  threadId?: string;
  hasAuthUser: boolean;
}) =>
  Boolean(
    input.knowledgeBaseId &&
      input.ragInput &&
      typeof input.threadId === "string" &&
      input.hasAuthUser,
  );

const resolveDefaultProviderThread = (
  threadId: string | undefined,
  userId: number | undefined,
) => {
  if (typeof threadId !== "string" || !userId) {
    return null;
  }

  return threadService.getThreadSummaryById(threadId, userId);
};

const resolveThreadWorkspaceRoot = (
  threadId: string | undefined,
  userId: number | undefined,
) => {
  if (typeof threadId !== "string" || !userId) {
    return null;
  }

  return threadService.getThreadWorkspaceRoot(threadId, userId);
};

const resolveAgentWorkspaceRoot = (
  threadId: string | undefined,
  userId: number | undefined,
) => {
  if (typeof threadId !== "string" || !userId) {
    return null;
  }

  return threadService.getEffectiveAgentWorkspaceRoot(threadId, userId);
};

const collectThreadRequestContext = (
  threadId: string | undefined,
  userId: number | undefined,
  options: { agentEnabled?: boolean } = {},
) => {
  if (typeof threadId !== "string" || !userId) {
    return {
      messages: [],
      executionNodes: [],
    };
  }

  const thread = threadService.getThreadSummaryById(threadId, userId);
  if (!thread) {
    return {
      messages: [],
      executionNodes: [],
    };
  }

  const harnessEnvironment = getHarnessEnvironmentSnapshot();
  const threadWorkspaceRoot = options.agentEnabled
    ? resolveAgentWorkspaceRoot(threadId, userId)
    : resolveThreadWorkspaceRoot(threadId, userId);
  const toolSurface = resolveChatToolSurface({
    agentEnabled:
      typeof options.agentEnabled === "boolean"
        ? options.agentEnabled
        : Boolean(thread.agentEnabled),
  });

  return threadRequestContextNode.createRequestContext(
    {
      ...thread,
      executionEnvironment: {
        platform: process.platform,
        shellFamily: harnessEnvironment.terminal.shellProfile.shellFamily,
        shellExecutable: harnessEnvironment.terminal.shellProfile.shell,
        workspaceRoot: options.agentEnabled
          ? threadWorkspaceRoot
          : threadWorkspaceRoot ?? harnessEnvironment.workspace.rootPath,
        cwd: options.agentEnabled
          ? threadWorkspaceRoot
          : threadWorkspaceRoot ?? harnessEnvironment.workspace.rootPath,
        availableTools: toolSurface.map((tool) => tool.id),
      },
    },
    userId,
  );
};

const toAssistantExecutionNodePrelude = (
  node: RequestContextExecutionNode,
) =>
  assistantExecutionNodeChunk({
    nodeId: node.nodeId,
    nodeType: node.nodeType,
    phase: node.phase,
    label: node.label,
    ...(node.summary ? { summary: node.summary } : {}),
    ...(node.details ? { details: node.details } : {}),
  });

const resolveThreadRoleLlmParams = (
  threadId: string | undefined,
  userId: number | undefined,
): Record<string, unknown> | undefined => {
  if (typeof threadId !== "string" || !userId) {
    return undefined;
  }

  const thread = threadService.getThreadSummaryById(threadId, userId);
  if (!thread?.roleId) {
    return undefined;
  }

  const role = roleService.getRoleById(thread.roleId, userId);
  if (!role) {
    return undefined;
  }

  const profile = role.llmProfile as RoleLlmProfileResponse;
  const params = Object.fromEntries(
    Object.entries({
      temperature: profile.temperature,
      topP: profile.topP,
      topK: profile.topK,
      maxTokens: profile.maxTokens,
      frequencyPenalty: profile.frequencyPenalty,
      presencePenalty: profile.presencePenalty,
    }).filter(([, value]) => typeof value === "number"),
  );

  return Object.keys(params).length > 0 ? params : undefined;
};

const resolveThreadAgentEnabled = (
  threadId: string | undefined,
  userId: number | undefined,
) => {
  if (typeof threadId !== "string" || !userId) {
    return false;
  }

  const thread = threadService.getThreadSummaryById(threadId, userId);
  return Boolean(thread?.agentEnabled);
};

const sendRagChatStream = ({
  app,
  reply,
  threadId,
  authUserId,
  userMessageId,
  prePersistedUserMessageId,
  ragInput,
  messages,
  requestContextMessages,
  requestContextPreludeChunks,
}: {
  app: FastifyInstance;
  reply: FastifyReply;
  threadId: string;
  authUserId: number;
  userMessageId?: string;
  prePersistedUserMessageId?: string;
  ragInput: NonNullable<ReturnType<typeof toRagInput>>;
  messages: ReturnType<typeof normalizeProxyChatMessages>;
  requestContextMessages?: ReturnType<typeof normalizeProxyChatMessages>;
  requestContextPreludeChunks?: string[];
}) => {
  // An unavailable Knowledge Base can throw before a RAG stream exists.
  // Record that definitive failure instead of stranding the appended turn.
  let stream: ReturnType<typeof createRagAssistantStream>;
  try {
    stream = createRagAssistantStream({
      threadId,
      userId: authUserId,
      userMessageId,
      prePersistedUserMessageId,
      ragInput,
      messages,
      requestContextMessages,
      requestContextPreludeChunks,
      log: app.log,
    });
  } catch (error) {
    if (prePersistedUserMessageId) {
      threadService.markAppendMessageFailed(
        threadId, authUserId, prePersistedUserMessageId,
      );
    }
    throw error;
  }
  prepareEventStreamReply(reply);
  return reply.send(stream);
};

/**
 * Build model context from the Host's persisted canonical conversation.
 * Cloud/Mobile must never be the authority for an existing Host transcript.
 */
const hostHistoryForProvider = (
  messages: ReturnType<typeof threadService.getMessages>,
): NormalizedChatMessage[] => normalizeProxyChatMessages(
  messages.flatMap((message): ProxyChatMessageInput[] => {
    if (message.role !== "system" && message.role !== "user" &&
        message.role !== "assistant") return [];
    const parts = message.parts.filter(
      (part): part is Extract<ProxyChatMessageInput["parts"][number],
        { type: "text" | "image" | "file" }> => part.type !== "data",
    );
    if (!parts.length && message.content.trim()) {
      parts.push({ type: "text", text: message.content });
    }
    if (!parts.length) return [];
    return [{
      id: message.id, role: message.role, parts,
    }];
  }),
);

const sendPersistedDefaultChatStream = ({
  app,
  reply,
  threadId,
  authUserId,
  localChujieToken,
  userMessageId,
  prePersistedUserMessage,
  messages,
  agentMessages,
  requestContextMessages,
  params,
  agentEnabled,
  requestedToolGroupIds,
  knowledgeBaseId,
  preludeChunks,
}: {
  app: FastifyInstance;
  reply: FastifyReply;
  threadId: string;
  authUserId: number;
  localChujieToken?: string;
  userMessageId?: string;
  prePersistedUserMessage?: { id: string; message: NormalizedChatMessage };
  messages: ReturnType<typeof normalizeProxyChatMessages>;
  agentMessages?: ReturnType<typeof normalizeProxyChatMessages>;
  requestContextMessages?: ReturnType<typeof normalizeProxyChatMessages>;
  params?: Record<string, unknown>;
  agentEnabled?: boolean;
  requestedToolGroupIds?: string[];
  knowledgeBaseId?: string | null;
  preludeChunks?: string[];
}) => {
  const workspaceRoot = agentEnabled
    ? resolveAgentWorkspaceRoot(threadId, authUserId)
    : resolveThreadWorkspaceRoot(threadId, authUserId);
  if (agentEnabled && !workspaceRoot) {
    throw badRequest("Agent workspace is unavailable");
  }
  const { latestUserMessageId, latestUserMessage } = prePersistedUserMessage
    ? {
        latestUserMessageId: prePersistedUserMessage.id,
        latestUserMessage: prePersistedUserMessage.message,
      }
    : persistVisibleUserMessage({
        threadId, userId: authUserId, userMessageId, messages,
      });
  const assistantMessageId = crypto.randomUUID();
  let agentAssistantMetadata: Record<string, unknown> | undefined;

  prepareEventStreamReply(reply);
  return reply.send(
    providerProxyService.createPersistedChatStream({
      requestedProvider: "default",
      threadId,
      userId: authUserId,
      userMessageId: latestUserMessageId,
      assistantMessageId,
      messages,
      params,
      ...(preludeChunks ? { preludeChunks } : {}),
      executeFullAnswer: async ({ emitToolEvent, emitExecutionNode }) => {
        if (agentEnabled) {
          const resolvedAgentWorkspaceRoot = workspaceRoot;
          if (!resolvedAgentWorkspaceRoot) {
            throw new Error("Agent workspace is unavailable");
          }
          const goalText = latestUserMessage.content.trim();
          const { run, output } = await withLocalChujieAuthority({ token: localChujieToken, userId: authUserId, threadId }, () => createAndRunAgent({
            threadId,
            userId: authUserId,
            goalText: goalText || "回答用户当前问题",
            assistantMessageId,
            assistantParentId: latestUserMessageId,
            messages: agentMessages ?? messages,
            requestContextMessages,
            params,
            knowledgeBaseId,
            workspaceRoot: resolvedAgentWorkspaceRoot,
            requestedToolGroupIds,
            onExecutionNode: emitExecutionNode,
          }));

          agentAssistantMetadata = {
            agent: {
              status: output.status,
              runId: run.id,
              traceId: run.traceId,
              ...(output.pendingApproval
                ? { pendingApproval: output.pendingApproval }
                : {}),
              ...(output.blockedReason
                ? { blockedReason: output.blockedReason }
                : {}),
              ...(output.terminalReason
                ? { terminalReason: output.terminalReason }
                : {}),
              ...(output.errorMessage ? { errorMessage: output.errorMessage } : {}),
            },
          };

          if (run.status === "cancelled") {
            return {
              answer: "Agent 运行已取消。",
              isFinal: true,
            };
          }

          if (output.pendingApproval) {
            return {
              answer: "等待审批",
              isFinal: false,
            };
          }

          const durableAnswer =
            output.answer.trim() ||
            (output.status === "waiting_user"
              ? "Agent 正在等待你的输入。"
              : output.status === "failed"
                ? "Agent 运行失败。"
                : output.status === "blocked"
                  ? "Agent 已阻断，请检查运行状态。"
                  : "Agent 已完成。");

          return {
            answer: durableAnswer,
            isFinal: true,
          };
        }

        const toolLoopResult = await executeDefaultChatToolLoop({
          requestedProvider: "default",
          threadId,
          userId: authUserId,
          agentEnabled: false,
          messages,
          params,
          onToolEvent: emitToolEvent,
          onExecutionNode: emitExecutionNode,
        });

        if (toolLoopResult) {
          return toolLoopResult.answer;
        }

        return providerProxyService.generateTextForRole("llm", messages, params);
      },
      onComplete: async ({ answer, finishReason }) => {
        if (finishReason !== "stop" || !answer.trim()) {
          if (finishReason === "error" && prePersistedUserMessage) {
            threadService.markAppendMessageFailed(
              threadId, authUserId, latestUserMessageId,
            );
          }
          return;
        }

        if (!agentEnabled) {
          persistAssistantMessage({
            threadId,
            userId: authUserId,
            assistantMessageId,
            parentId: latestUserMessageId,
            content: answer,
            ...(agentAssistantMetadata ? { metadata: agentAssistantMetadata } : {}),
          });
        }

        void (async () => {
          try {
            const currentThread = threadService.getThreadSummaryById(
              threadId,
              authUserId,
            );
            const latestUserText = getLatestUserTitleSeed(latestUserMessage);
            if (latestUserText && shouldGenerateTitle(currentThread?.title)) {
              const title = await generateThreadTitleFromMessages({
                question: latestUserText,
                answer,
                streamTaskChatText: (titleMessages) =>
                  providerProxyService.streamTaskChatText(titleMessages),
              });
              threadService.updateThread(threadId, authUserId, {
                title,
              });
            }
          } catch (titleError) {
            const fallbackTitle = getFallbackThreadTitle(
              getLatestUserTitleSeed(latestUserMessage),
            );
            if (
              shouldGenerateTitle(
                threadService.getThreadSummaryById(threadId, authUserId)?.title,
              ) &&
              fallbackTitle !== "新对话"
            ) {
              threadService.updateThread(threadId, authUserId, {
                title: fallbackTitle,
              });
            }
            app.log.warn(
              { err: titleError, threadId, fallbackTitle },
              "[proxy-provider] failed to generate non-RAG thread title",
            );
          }
        })();
      },
    }),
  );
};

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

      return reply.send(providerProxyService.streamTaskChat(messages));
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

      let messages = normalizeProxyChatMessages(request.body.messages);

      if (messages.length === 0) {
        throw badRequest("No valid chat messages provided");
      }
      const appendRequest = request.body.appendAtTail;
      // Paired devices and Cloud Mobile both enter this same business route.
      // Neither may use Desktop branch-edit persistence by omitting the
      // canonical append cursor: that could truncate Host history the Mobile
      // client has not seen yet.
      const isRemoteCaller = Boolean(
        request.remoteDevice || request.cloudRemoteCaller,
      );
      if (isRemoteCaller && !appendRequest) {
        throw badRequest(
          "Remote chat sends require appendAtTail with the canonical Host tail",
        );
      }
      if (appendRequest && (request.params.provider !== "default" ||
          typeof request.body.id !== "string" || !request.authUser ||
          typeof request.body.messageId !== "string" ||
          !request.body.messageId.trim() ||
          messages.length !== 1 || messages[0]?.role !== "user")) {
        throw badRequest("Canonical append requires a single user turn, thread, message id and authenticated owner");
      }

      if (request.params.provider === "default") {
        const threadId = request.body.id;
        const authUser = request.authUser;
        const thread = resolveDefaultProviderThread(threadId, authUser?.id);
        const agentEnabled = appendRequest
          ? Boolean(thread?.agentEnabled)
          : typeof request.body.agentEnabled === "boolean"
            ? request.body.agentEnabled
            : resolveThreadAgentEnabled(threadId, authUser?.id);
        // The Host selects the candidate for every authenticated Agent turn,
        // independently of the client. Ordinary non-Agent chat stays direct.
        const candidate=durableChatEnabled()&&agentEnabled;
        if(candidate&&(!thread||!authUser||!threadId))
          throw badRequest("Durable Agent chat requires an authenticated owned thread");
        if(threadId&&authUser&&hasActiveDurableChat(threadId,authUser.id))throw badRequest("An unsettled Durable run owns this thread; resolve the existing run before sending a new turn");
        if(candidate&&threadId&&authUser&&agentRunRepository.findUnsettledRun(threadId,authUser.id))
          throw badRequest("An unsettled historical Agent run owns this thread");
        if(candidate&&!appendRequest&&!request.body.clientRequestId?.trim())
          throw badRequest("Durable Desktop chat requires a stable clientRequestId for this send");
        if(durableChatEnabled()&&thread?.knowledgeBaseId)
          throw badRequest("This candidate does not support a Knowledge Base");
        if (agentEnabled && typeof threadId === "string" && authUser) {
          const workspaceRoot = threadService.ensureEffectiveAgentWorkspaceRoot(
            threadId,
            authUser.id,
          );
          if (!workspaceRoot) {
            throw badRequest("Agent workspace is unavailable");
          }
        }
        // Preflight against a read-only canonical snapshot. The actual
        // append/branch edit and Run binding commit together after preflight.
        const before=candidate&&threadId&&authUser?threadService.getMessages(threadId,authUser.id):undefined;
        const appendMessage=appendRequest?messages[0]:undefined;
        const tailConflict=()=>createRouteError({statusCode:409,code:"THREAD_TAIL_CONFLICT",message:"Desktop conversation changed; reload history before sending"});
        if(candidate&&appendRequest&&before){
          if((before.at(-1)?.id??null)!==appendRequest.expectedTailMessageId)throw tailConflict();
          messages=[...hostHistoryForProvider(before),{...appendMessage!,id:request.body.messageId}];
        }
        const appended = !candidate&&appendRequest && threadId && authUser
          ? threadService.appendMessageAtTail(
              threadId, authUser.id, appendRequest.expectedTailMessageId, {
                id: request.body.messageId,
                role: "user",
                content: getNormalizedMessageText(messages[0]),
                parts: messages[0]?.parts,
              },
            )
          : null;
        if (appended) messages = hostHistoryForProvider(appended.messages);
        const requestContextContext = collectThreadRequestContext(
          threadId,
          authUser?.id,
          { agentEnabled },
        );
        const requestContextMessages = requestContextContext.messages;
        const ragInput = toRagInput(messages);
        const roleLlmParams = resolveThreadRoleLlmParams(threadId, authUser?.id);
        const useThreadRag = shouldUseThreadRag({
          knowledgeBaseId: thread?.knowledgeBaseId,
          ragInput,
          threadId,
          hasAuthUser: Boolean(authUser),
        });

        if(candidate&&threadId&&authUser){
          // Preflight the same resolver and context projection used by the
          // native execution path. A failure must precede message persistence.
          const { preflightConfiguredDurableChat } = await import("@/agent/durable-runtime/configured-model");
          let runtimeMessages:typeof messages;
          try {
            runtimeMessages=await preflightConfiguredDurableChat({messages,requestContextMessages,params:roleLlmParams});
          } catch (error) {
            const detail=error instanceof Error&&/^(Configured Main model does not declare image input support|Durable images require|Invalid (?:or oversized )?Durable image|Durable document attachments)/.test(error.message)?": "+error.message:"";
            throw badRequest("The configured model roles or conversation context are not supported by the Durable candidate"+detail);
          }
          // The lazy module load yields. Recheck ownership immediately before
          // the synchronous persistence/admission boundary.
          if(hasActiveDurableChat(threadId,authUser.id))
            throw badRequest("An unsettled Durable run owns this thread; resolve the existing run before sending a new turn");
          const workspaceRoot=resolveAgentWorkspaceRoot(threadId,authUser.id);
          if(!workspaceRoot)throw badRequest("Agent workspace unavailable");
          const latest=messages.at(-1);
          if(latest?.role!=="user")throw badRequest("Durable chat requires a final user turn");
          const parentId=appendRequest?request.body.messageId!:(latest.id?.trim()?latest.id:request.body.messageId?.trim()?request.body.messageId:crypto.randomUUID());
          const assistantMessageId=request.body.clientRequestId&&!appendRequest
            ?"durable-"+createHash("sha256").update(JSON.stringify([authUser.id,threadId,request.body.clientRequestId])).digest("hex")
            :crypto.randomUUID();
          const started=startDurableChat({threadId,userId:authUser.id,assistantMessageId,parentId,
            goalText:getNormalizedMessageText(latest).trim()||"回答用户当前问题",
            runtimeInput:{messages:runtimeMessages,requestContextMessages,params:roleLlmParams,
              workspaceRoot,requestedToolGroupIds:request.body.requestedToolGroupIds},
            persistParent:()=>{
              // The append implementation checks tail, duplicate and pending
              // user turn itself. Desktop also rejects changes during async
              // preflight, without converting a deliberate edit into append.
              if(JSON.stringify(threadService.getMessages(threadId,authUser.id))!==JSON.stringify(before))throw tailConflict();
              if(appendRequest)threadService.appendMessageAtTail(threadId,authUser.id,appendRequest.expectedTailMessageId,{
                id:parentId,role:"user",content:getNormalizedMessageText(appendMessage!),parts:appendMessage!.parts,
              });
              else persistVisibleUserMessage({threadId,userId:authUser.id,userMessageId:parentId,messages});
            },
          },undefined,!isRemoteCaller&&request.headers.authorization?.startsWith("Bearer ")?request.headers.authorization.slice(7):undefined);
          prepareEventStreamReply(reply);
          reply.header("x-mira-agent-runtime","durable");
          return reply.send(started.stream);
        }

        if (!agentEnabled && useThreadRag && authUser && ragInput && typeof threadId === "string") {
          return sendRagChatStream({
            app,
            reply,
            threadId,
            authUserId: authUser.id,
            userMessageId: request.body.messageId,
            ...(appended ? { prePersistedUserMessageId: appended.latestUserMessage.id } : {}),
            ragInput,
            messages,
            requestContextMessages,
            requestContextPreludeChunks: requestContextContext.executionNodes.map(
              (node) => toAssistantExecutionNodePrelude(node),
            ),
          });
        }

        const defaultChatMessages = [
          ...requestContextMessages,
          ...messages,
        ];

        if (thread?.knowledgeBaseId) {
          app.log.warn(
            {
              scope: "proxy-provider",
              event: "rag-branch-skipped",
              hasThreadId: typeof threadId === "string",
              hasAuthUser: Boolean(authUser),
              hasRagInput: Boolean(ragInput),
              threadFound: Boolean(thread),
              knowledgeBaseId: thread.knowledgeBaseId,
              threadId,
            },
            "[proxy-provider] knowledge-base thread skipped RAG branch",
          );
        }

        if (typeof threadId === "string" && authUser) {
          return sendPersistedDefaultChatStream({
            app,
            reply,
            threadId,
            authUserId: authUser.id,
            localChujieToken: !isRemoteCaller && request.headers.authorization?.startsWith("Bearer ")
              ? request.headers.authorization.slice(7) : undefined,
            userMessageId: request.body.messageId,
            ...(appended ? {
              prePersistedUserMessage: {
                id: appended.latestUserMessage.id,
                message: messages[messages.length - 1]!,
              },
            } : {}),
            messages: defaultChatMessages,
            agentMessages: messages,
            requestContextMessages,
            params: roleLlmParams,
            agentEnabled,
            requestedToolGroupIds: request.body.requestedToolGroupIds,
            knowledgeBaseId: thread?.knowledgeBaseId ?? null,
            preludeChunks: [],
          });
        }
      }

      prepareEventStreamReply(reply);
      return reply.send(
        providerProxyService.streamChat(
          request.params.provider as ProxyProviderParam,
          messages,
        ),
      );
    }),
  );
};
