import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { agentBudgetRepository, AGENT_BUDGET_LIMITS, DEFAULT_AGENT_BUDGET, isAgentBudgetSettings, type AgentBudgetSettings } from "@/db/repositories/agent-budget.repository";
import { success } from "@/utils/index.js";
import { badRequest, forbidden, unauthorized, routeHandler } from "@/utils/route-errors.js";
import { errorEnvelope, successEnvelope } from "@/routes/schema-helpers.js";

const settingsSchema = {
  type: "object", additionalProperties: false, required: ["maxRequests", "maxWallSeconds"],
  properties: {
    maxRequests: { type: "integer", minimum: 1, maximum: AGENT_BUDGET_LIMITS.maxRequests },
    maxWallSeconds: { type: "integer", minimum: 1, maximum: AGENT_BUDGET_LIMITS.maxWallSeconds },
  },
} as const;
const responseSchema = { type: "object", required: ["settings", "defaults", "limits"], properties: {
  settings: settingsSchema, defaults: settingsSchema, limits: settingsSchema,
} } as const;
function localUser(request: FastifyRequest) {
  if (!request.authUser) throw unauthorized("Missing auth token");
  if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Agent budget settings are local to the Host.");
  return request.authUser.id;
}
const snapshot = (settings: AgentBudgetSettings) => ({ settings, defaults: DEFAULT_AGENT_BUDGET, limits: AGENT_BUDGET_LIMITS });
const agentBudgetRoute: FastifyPluginAsync = async app => {
  app.get("/agent-budget-settings", {
    schema: { tags: ["General Settings"], operationId: "getAgentBudgetSettings", response: { 200: successEnvelope(responseSchema), 401: errorEnvelope, 403: errorEnvelope } },
  }, routeHandler("Failed to read Agent budget", async request => success(snapshot(agentBudgetRepository.get(localUser(request))))));
  app.put<{ Body: AgentBudgetSettings }>("/agent-budget-settings", {
    schema: { tags: ["General Settings"], operationId: "updateAgentBudgetSettings", body: settingsSchema, response: { 200: successEnvelope(responseSchema), 400: errorEnvelope, 401: errorEnvelope, 403: errorEnvelope } },
  }, routeHandler("Failed to save Agent budget", async request => {
    const userId = localUser(request);
    if (!isAgentBudgetSettings(request.body)) throw badRequest("Invalid Agent budget.");
    return success(snapshot(agentBudgetRepository.update(userId, request.body)));
  }));
};
export default agentBudgetRoute;
