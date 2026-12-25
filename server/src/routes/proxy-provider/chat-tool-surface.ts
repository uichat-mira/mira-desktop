import { resolveHarnessToolExposure } from "@/harness/exposure.js";

/** External MCP projections are disclosed separately from built-in tools. */
export const resolveChatToolSurface = (sharedWorkspace = false) =>
  resolveHarnessToolExposure({ source: "agent_intent", ...(sharedWorkspace && { sharedWorkspace }) }).visibleDefinitions.filter(
    (tool) => !(tool.tags.includes("external") && tool.tags.includes("mcp")),
  );
