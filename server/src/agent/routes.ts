import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from "fastify";
import { requireAuth, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { routeHandler } from "@/utils/route-errors";
import { success } from "@/utils/index";
import { successEnvelope, errorEnvelope } from "@/routes/schema-helpers";
import { notFound, badRequest } from "@/utils/route-errors";
import { localCloudAnswer } from "./durable-runtime/cloud-models";
import { isCloudTool, localCloudReader } from "./durable-runtime/cloud-turn";
import type { AgentRun } from "./types";
import { getAgentRunById } from "./run-read";
import { attachDurableChat, cancelDurableChat, decideDurableChat, isDurableChatRun, readDurableChatRun, recoverDurableChat } from "./durable-runtime/chat-transport";
import { registerTrajectoryRoutes } from "./durable-runtime/trajectory-routes";
import { prepareEventStreamReply } from "@/routes/proxy-provider/stream-protocol";

const agentApprovalRequestSchema = {
  type: "object",
  required: ["id", "runId", "stepId", "toolId", "reason", "createdAt"],
  properties: {
    id: { type: "string" },
    runId: { type: "string" },
    stepId: { type: "string" },
    toolId: { type: "string" },
    toolCallId: { type: "string" },
    reason: { type: "string" },
    input: {
      type: "object",
      additionalProperties: true,
    },
    inputHash: { type: "string" },
    createdAt: { type: "string" },
  },
} as const;

const agentRunSchema = {
  type: "object",
  required: [
    "id",
    "threadId",
    "userId",
    "goal",
    "status",
    "observations",
    "traceId",
    "createdAt",
    "updatedAt",
  ],
  properties: {
    id: { type: "string" },
    threadId: { type: "string" },
    userId: { type: "number" },
    goal: { type: "object", additionalProperties: true },
    status: {
      type: "string",
      enum: ["queued", "running", "waiting_approval", "waiting_user", "completed", "failed", "blocked", "cancelled"],
    },
    observations: {
      type: "array",
      items: { type: "object", additionalProperties: true },
    },
    traceId: { type: "string" },
    blockedReason: { type: "string" },
    terminalReason: { type: "string" },
    pendingApproval: agentApprovalRequestSchema,
    pendingToolCall: {
      type: "object",
      additionalProperties: true,
    },
    selectedToolId: { type: "string" },
    contextBudget: {
      type: "object",
      additionalProperties: true,
    },
    createdAt: { type: "string" },
    updatedAt: { type: "string" },
  },
} as const;

type AgentRouteParams = {
  runId: string;
};

const TERMINAL_AGENT_RUN_STATUSES = new Set<AgentRun["status"]>([
  "completed",
  "failed",
  "blocked",
  "cancelled",
]);

const verifyRunOwnership = (run: AgentRun | undefined, userId: number) => {
  if (!run) {
    return null;
  }

  return run.userId === userId ? run : null;
};

// Run authority follows existing authenticated ownership and route scopes.
// Native browser authority is an independent local-only credential.
const localBrowserToken=(request:FastifyRequest)=>{
  const header=request.headers.authorization;
  return !request.remoteDevice&&!request.cloudRemoteCaller&&header?.startsWith("Bearer ")&&verifyLocalBrowserProfileToken(header.slice(7))?header.slice(7):undefined;
};

const registerAgentRoutes: FastifyPluginAsync = async (app: FastifyInstance) => {
  app.addHook("preHandler", requireAuth);
  registerTrajectoryRoutes(app);

  app.get<{ Params: AgentRouteParams }>(
    "/agent/runs/:runId",
    {
      schema: {
        tags: ["Agent"],
        summary: "Get an agent run",
        operationId: "getAgentRun",
        response: {
          200: successEnvelope(agentRunSchema),
          404: errorEnvelope,
        },
      },
    },
    routeHandler("获取 Agent Run 失败", async (request) => {
      const authUser = request.authUser;
      if (!authUser) {
        throw notFound("Agent run not found");
      }

      const run = getAgentRunById(request.params.runId);
      const visibleRun = verifyRunOwnership(run, authUser.id);
      if (!visibleRun) {
        throw notFound("Agent run not found");
      }

      if(isDurableChatRun(visibleRun)){
        const result = await readDurableChatRun(visibleRun, authUser.id);
        if (result.pendingApproval && isCloudTool(result.pendingApproval.toolId) &&
            !localCloudReader(visibleRun, localBrowserToken(request))) {
          return success({ ...result, pendingApproval: undefined });
        }
        return success(result);
      }
      return success(visibleRun);
    }),
  );

  app.get<{Params:AgentRouteParams}>("/agent/runs/:runId/local-answer", routeHandler("读取本机回答失败", async(request, reply) => {
    reply.header("Cache-Control", "no-store");
    const token = localBrowserToken(request);
    const run = token && request.authUser && verifyRunOwnership(
      getAgentRunById((request.params as AgentRouteParams).runId), request.authUser.id);
    if (!run || !isDurableChatRun(run)) throw notFound("Agent run not found");
    const answer = localCloudAnswer(run, token);
    return success(answer ? { ...answer, threadId: run.threadId, messageId: run.assistantMessageId } : null);
  }));

  app.get<{Params:AgentRouteParams}>("/agent/runs/:runId/events",routeHandler("获取 Durable 事件失败",async(request,reply)=>{
    if(!request.authUser)throw notFound("Agent run not found");
    const run=verifyRunOwnership(getAgentRunById((request.params as AgentRouteParams).runId),request.authUser.id);
    if(!run||!isDurableChatRun(run))throw notFound("Agent run not found");
    const stream=attachDurableChat(run,request.authUser.id,!request.remoteDevice&&!request.cloudRemoteCaller);
    prepareEventStreamReply(reply);
    return reply.send(stream);
  }));

  app.post<{Params:AgentRouteParams}>("/agent/runs/:runId/recover",routeHandler("恢复 Durable 运行失败",async(request,reply)=>{
    if(!request.authUser)throw notFound("Agent run not found");
    const run=verifyRunOwnership(getAgentRunById((request.params as AgentRouteParams).runId),request.authUser.id);
    if(!run||!isDurableChatRun(run))throw notFound("Agent run not found");
    const stream=await recoverDurableChat(run,request.authUser.id,undefined,localBrowserToken(request),!request.remoteDevice&&!request.cloudRemoteCaller);
    prepareEventStreamReply(reply);
    return reply.send(stream);
  }));

  app.post<{ Params: AgentRouteParams; Body: { approvalId?: string } }>(
    "/agent/runs/:runId/approve",
    {
      schema: {
        tags: ["Agent"],
        summary: "Approve a pending agent run",
        operationId: "approveAgentRun",
        response: {
          200: successEnvelope(agentRunSchema),
          404: errorEnvelope,
        },
      },
    },
    routeHandler("审批 Agent Run 失败", async (request) => {
      const authUser = request.authUser;
      if (!authUser) {
        throw notFound("Agent run not found");
      }

      const run = getAgentRunById(request.params.runId);
      const visibleRun = verifyRunOwnership(run, authUser.id);
      if (!visibleRun) {
        throw notFound("Agent run not found");
      }

      if(isDurableChatRun(visibleRun)){
        return success(await decideDurableChat(visibleRun,authUser.id,request.body?.approvalId,true,localBrowserToken(request)));
      }
      if (TERMINAL_AGENT_RUN_STATUSES.has(visibleRun.status)) return success(visibleRun);
      throw badRequest("Historical Agent runs are read-only and cannot resume under the Durable Host");
    }),
  );

  app.post<{ Params: AgentRouteParams; Body: { approvalId?: string } }>(
    "/agent/runs/:runId/reject",
    {
      schema: {
        tags: ["Agent"],
        summary: "Reject a pending agent run",
        operationId: "rejectAgentRun",
        response: {
          200: successEnvelope(agentRunSchema),
          404: errorEnvelope,
        },
      },
    },
    routeHandler("拒绝 Agent Run 失败", async (request) => {
      const authUser = request.authUser;
      if (!authUser) {
        throw notFound("Agent run not found");
      }

      const run = getAgentRunById(request.params.runId);
      const visibleRun = verifyRunOwnership(run, authUser.id);
      if (!visibleRun) {
        throw notFound("Agent run not found");
      }

      if(isDurableChatRun(visibleRun)){
        return success(await decideDurableChat(visibleRun,authUser.id,request.body?.approvalId,false,localBrowserToken(request)));
      }
      if (TERMINAL_AGENT_RUN_STATUSES.has(visibleRun.status)) return success(visibleRun);
      throw badRequest("Historical Agent runs are read-only and cannot resume under the Durable Host");
    }),
  );

  app.post<{ Params: AgentRouteParams }>(
    "/agent/runs/:runId/cancel",
    {
      schema: {
        tags: ["Agent"],
        summary: "Cancel an agent run",
        operationId: "cancelAgentRun",
        response: {
          200: successEnvelope(agentRunSchema),
          404: errorEnvelope,
        },
      },
    },
    routeHandler("取消 Agent Run 失败", async (request) => {
      const authUser = request.authUser;
      if (!authUser) {
        throw notFound("Agent run not found");
      }

      const run = getAgentRunById(request.params.runId);
      const visibleRun = verifyRunOwnership(run, authUser.id);
      if (!visibleRun) {
        throw notFound("Agent run not found");
      }

      if(isDurableChatRun(visibleRun)){
        return success(await cancelDurableChat(visibleRun,authUser.id));
      }
      if (TERMINAL_AGENT_RUN_STATUSES.has(visibleRun.status)) return success(visibleRun);
      throw badRequest("Historical Agent runs are read-only and cannot resume under the Durable Host");
    }),
  );
};

export default registerAgentRoutes;
