import type { FastifyPluginAsync } from "fastify";
import { AGENT_EXECUTION_STRENGTHS, type AgentExecutionStrength } from "@/agent/request-budget/host-policy";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { success } from "@/utils";
import { forbidden, routeHandler } from "@/utils/route-errors";
import { successEnvelope } from "@/routes/schema-helpers";

const bodySchema = { type: "object", additionalProperties: false, required: ["strength"], properties: { strength: { enum: AGENT_EXECUTION_STRENGTHS } } } as const;
const route: FastifyPluginAsync = async app => {
  app.get("/agent-execution-settings", { schema: { response: { 200: successEnvelope(bodySchema) } } }, routeHandler("Failed to read Agent settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({strength:agentExecutionSettingsRepository.get(request.authUser!.id)});
  }));
  app.put<{ Body: { strength: AgentExecutionStrength } }>("/agent-execution-settings", { schema: { body: bodySchema, response: { 200: successEnvelope(bodySchema) } } }, routeHandler("Failed to update Agent settings", async request => {
    if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local Agent settings only");
    return success({strength:agentExecutionSettingsRepository.set(request.authUser!.id, request.body.strength)});
  }));
};
export default route;
