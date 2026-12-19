import type { ToolDefinition } from "../../tools/core/definitions.js";
import type { HarnessExposurePolicyInput } from "./types.js";
import { isNativeOfficeTool } from "../native-office-scope.js";
import { resolveToolRuntimeReadiness } from "../runtime-readiness.js";

const INTERNAL_TERMINAL_COMPAT_TOOL_IDS = new Set([
  "terminal_session",
]);

export const getDefinitionBlockReason = (
  definition: ToolDefinition,
  input?: HarnessExposurePolicyInput,
): string | undefined => {
  if (
    definition.source === "internal" &&
    INTERNAL_TERMINAL_COMPAT_TOOL_IDS.has(definition.id)
  ) {
    return "Legacy terminal alias is not part of the public Terminal contract.";
  }

  if (definition.source === "internal" && isNativeOfficeTool(definition.id) && !input?.nativeAgent) {
    return "WenShu domain tools are admitted only to the native Agent scope.";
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
