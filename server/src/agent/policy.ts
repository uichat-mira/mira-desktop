import type { ToolDefinition } from "@/tools/core/definitions";
import { evaluateBrowserPolicy } from "@/tools/core/permissions.js";

export type AgentPolicyDecision =
  | { type: "allow"; reason: string }
  | { type: "require_approval"; reason: string }
  | { type: "deny"; reason: string };

const SAFE_AUTO_DOMAINS = new Set<ToolDefinition["domain"]>([
  "read",
  "web_search",
]);

export const evaluateAgentToolPolicy = (
  definition: ToolDefinition,
  userId?: number,
): AgentPolicyDecision => {
  const browser=evaluateBrowserPolicy(definition,userId);
  if(browser)return {type:browser.type,reason:browser.reason??"Allowed by browser policy."};

  if (definition.capabilities.requiresApproval) {
    return {
      type: "require_approval",
      reason: `${definition.id} requires explicit approval before Agent execution.`,
    };
  }

  if (definition.capabilities.sideEffect !== "none") {
    if (definition.domain === "web_search") {
      return {
        type: "allow",
        reason: "Web search is an approved low-risk network capability for Agent MVP.",
      };
    }

    return {
      type: "require_approval",
      reason: `${definition.id} has side effect "${definition.capabilities.sideEffect}".`,
    };
  }

  if (SAFE_AUTO_DOMAINS.has(definition.domain)) {
    return {
      type: "allow",
      reason: `${definition.id} is allowed for Agent MVP.`,
    };
  }

  return {
    type: "require_approval",
    reason: `${definition.id} is outside the Agent MVP auto-run surface.`,
  };
};

