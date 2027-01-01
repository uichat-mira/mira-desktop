import { registerContextSettingsRoutes } from "./agent-context-settings";
import { configuredMainEffort } from "@/agent/durable-runtime/configured-model";
import { TOOL_APPROVAL_THRESHOLDS, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import type { FastifyPluginAsync } from "fastify";
import { AGENT_EXECUTION_STRENGTHS, type AgentExecutionStrength } from "@/agent/execution-settings";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { success } from "@/utils";
import { forbidden, routeHandler } from "@/utils/route-errors";
import { successEnvelope } from "@/routes/schema-helpers";

const properties = { strength: { enum: [...AGENT_EXECUTION_STRENGTHS,null] }, autoCompaction: { type:"boolean" }, maxTurns:{type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER} } as const;
const effortSchema={type:"object",additionalProperties:false,required:["levels","defaultLevel"],properties:{levels:{type:"array",items:{enum:AGENT_EXECUTION_STRENGTHS}},defaultLevel:{enum:AGENT_EXECUTION_STRENGTHS}}} as const;
const bodySchema = {type:"object",additionalProperties:false,required:["strength","autoCompaction","maxTurns","effort"],properties:{...properties,effort:effortSchema}} as const;
const patchSchema = {type:"object",additionalProperties:false,minProperties:1,properties} as const;
const approvalSchema = { type: "object", additionalProperties: false, required: ["threshold"], properties: { threshold: { enum: TOOL_APPROVAL_THRESHOLDS } } } as const;
const route: FastifyPluginAsync = async app => {
  registerContextSettingsRoutes(app);
  app.get("/agent-approval-settings", { schema: { response: { 200: successEnvelope(approvalSchema) } } }, routeHandler("Failed to read approval settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({threshold:agentExecutionSettingsRepository.getApproval(request.authUser!.id)});
  }));
  app.put<{ Body: { threshold: ToolApprovalThreshold } }>("/agent-approval-settings", { schema: { body: approvalSchema, response: { 200: successEnvelope(approvalSchema) } } }, routeHandler("Failed to update approval settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({threshold:agentExecutionSettingsRepository.setApproval(request.authUser!.id,request.body.threshold)});
  }));
  app.get("/agent-execution-settings", { schema: { response: { 200: successEnvelope(bodySchema) } } }, routeHandler("Failed to read Agent settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({...agentExecutionSettingsRepository.getSettings(request.authUser!.id),effort:configuredMainEffort(request.authUser!.id)});
  }));
  app.put<{ Body: Partial<{ strength: AgentExecutionStrength|null;autoCompaction:boolean;maxTurns:number }>  }>("/agent-execution-settings", { schema: { body: patchSchema, response: { 200: successEnvelope(bodySchema) } } }, routeHandler("Failed to update Agent settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({...agentExecutionSettingsRepository.setSettings(request.authUser!.id, request.body),effort:configuredMainEffort(request.authUser!.id)});
  }));
};
export default route;
