import { isForgeTool } from "@ui-chat-mira/core";
import { MEMORY_TOOL, SESSION_SEARCH } from "../../tools/native/memory.tool.js";
import { sharedOfficeTool } from "../../integrations/feishu-office/bot-identity.js";
import type { ToolDefinition } from "../../tools/core/definitions.js";
import type { HarnessExposurePolicyInput } from "./types.js";
import { resolveToolRuntimeReadiness } from "../runtime-readiness.js";

const INTERNAL_TERMINAL_COMPAT_TOOL_IDS = new Set([
  "terminal_session",
]);

export const getDefinitionBlockReason = (
  definition: ToolDefinition,
  input?: HarnessExposurePolicyInput,
): string | undefined => {
  if ((definition.id === MEMORY_TOOL || definition.id === SESSION_SEARCH || isForgeTool(definition.id)) && (!input?.nativeAgent || input.sharedWorkspace || input.source !== "agent_intent"))
    return "This capability requires the account owner's private conversation.";
  if (definition.source === "internal" && definition.domain === "pi_channel") {
    // Only Durable has an authenticated run, user and conversation. Its
    // admission projection restricts shared audiences to their own chat.
    if (!input?.nativeAgent) return "Channel delivery requires a native conversation.";
    if (definition.id === "channel_targets" || definition.id === "channel_send" || definition.id === "channel_history") return undefined;
  }
  if (input?.sharedWorkspace) {
    const access = definition.capabilities;
    // A process can access the host even when its working directory is bound.
    const local = access.workspaceBound && !access.networkAccess &&
      (access.sideEffect === "none" || access.sideEffect === "local-write");
    const publicRead = access.publicDataOnly && definition.behavior?.readOnly;
    // Only the current robot's scoped methods can pass external admission below.
    const office = input.nativeAgent && definition.source === "external" && sharedOfficeTool(definition.id);
    if (!office && (definition.source !== "internal" || !(local || publicRead))) {
      return "This capability requires the account owner's private context.";
    }
  }
  if (
    definition.source === "internal" &&
    INTERNAL_TERMINAL_COMPAT_TOOL_IDS.has(definition.id)
  ) {
    return "Legacy terminal alias is not part of the public Terminal contract.";
  }


  if (definition.id === "generate_image" && !input?.nativeAgent && input?.source !== "tools_list")
    return "Image generation requires an enabled native chat session.";

  // External MCP exposure follows the user's explicit Agent Access switch only.
  // Harness does not apply semantic, domain, sandbox, browser, or terminal heuristics.
  if (definition.source === "external") {
    if (!input?.allowExternal || !input.allowedExternalToolIds?.includes(definition.id)) {
      return "External MCP capability is not explicitly enabled for Agent access.";
    }
  }

  const readiness = resolveToolRuntimeReadiness(definition.id);
  if (readiness.state === "unavailable") {
    return readiness.reason;
  }

  return undefined;
};
