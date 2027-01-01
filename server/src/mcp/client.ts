import {
  LATEST_PROTOCOL_VERSION, mcpServerSummary, McpClient, McpError, McpTimeoutError,
  McpConnectionClosedError, StreamableHttpTransport, type McpTransport,
} from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import { parseToolAnnotations } from "@ui-chat-mira/core/tool-risk";
import { toExternalMcpToolDefinition, toProjectedTool } from "./external-tool-adapter.js";
import type { ExternalMcpDiscoveredTool } from "./external.js";

export function createClient(timeoutMs: number) {
  return new McpClient({
    name: "Mira Desktop", version: "1.0.0",
    requestTimeoutMs: timeoutMs, connectTimeoutMs: timeoutMs,
  });
}

export async function negotiate(client: McpClient, transport: McpTransport) {
  if (transport instanceof StreamableHttpTransport) transport.setProtocolVersion(LATEST_PROTOCOL_VERSION);
  await client.connect(transport);
}

export function callFailure(error: unknown) {
  if (error instanceof McpOAuthAuthorizationRequiredError)
    return { code: "external_mcp_rejected", reason: "OAuth authorization required" };
  if (error instanceof McpError && [-32020, -32021, -32022, -32601, -32602].includes(error.code))
    return { code: "external_mcp_rejected", reason: "MCP request rejected (" + error.code + ")" };
  if (error instanceof Error && !(error instanceof McpError) &&
      (error.message.startsWith("MCP server asked for input this client does not provide:") ||
       error.message.startsWith("MCP tools/call still asks for input after ")))
    return { code: "external_mcp_input_required", reason: "MCP tool requires additional input" };
  const reason = error instanceof McpTimeoutError || (error instanceof Error && error.name === "TimeoutError")
    ? "Request timed out" : error instanceof McpConnectionClosedError ? "Connection closed" : "No definitive reply";
  return { code: "external_mcp_outcome_uncertain", reason };
}

interface ToolsListResult {
  tools?: Array<{
    name?: string;
    title?: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    annotations?: unknown;
  }>;
}

export const normalizeDiscoveredTools = (
  serverId: string,
  tools: ToolsListResult["tools"],
): ExternalMcpDiscoveredTool[] =>
  (tools ?? [])
    .filter((tool) => typeof tool.name === "string" && tool.name.trim())
    .map((tool) => {
      const remoteToolName = tool.name!.trim();
      const projected = toProjectedTool({
        serverId,
        serverDisplayName: serverId,
        remoteToolName,
        title: tool.title?.trim() || remoteToolName,
        description: tool.description ?? "",
        inputSchema: tool.inputSchema ?? { type: "object", additionalProperties: true },
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        ...(parseToolAnnotations(tool.annotations) ? { annotations: parseToolAnnotations(tool.annotations) } : {}),
      });
      return {
        name: projected.remoteToolName,
        title: projected.title,
        description: projected.description,
        inputSchema: projected.inputSchema,
        ...(projected.outputSchema ? { outputSchema: projected.outputSchema } : {}),
        ...(projected.annotations ? {annotations:projected.annotations} : {}),
        projectedCapabilityId: projected.id,
      };
    });

// Keep the server's first line as data. Never concatenate a remote instruction block into a prompt.
export function connectorSummary(description?: string, instructions?: string) {
  const first = mcpServerSummary(description, instructions);
  const line = first.split(/[\r\u0085\u2028\u2029]/u, 1)[0]!.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim();
  return Array.from(line).slice(0, 320).join("");
}

export function projectTool(server: { id: string; displayName: string }, tool: ExternalMcpDiscoveredTool, summary: string) {
  const projected = toProjectedTool({
    serverId: server.id,
    serverDisplayName: server.displayName,
    remoteToolName: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    ...(tool.annotations ? {annotations:tool.annotations} : {}),
  });
  return { ...toExternalMcpToolDefinition(projected), connector: { id: server.id, name: connectorSummary(server.displayName) || server.id, summary } };
}

export type McpReply = Awaited<ReturnType<McpClient["callTool"]>>;
export function toolResult(serverId: string, remoteToolName: string, safe: McpReply, recoveryOccurred = false) {
  return {
    content: safe.content.map(block => ({ ...block })),
    isError: safe.isError === true,
    structuredContent: {
      type: "external_mcp", serverId, remoteToolName, invocationStatus: "completed", recoveryOccurred,
      result: {
        ...safe,
        content: safe.content.map(block => block.type === "image"
          ? { type: "image", mimeType: block.mimeType, omittedFromStructuredResult: true }
          : block),
      },
    },
  };
}
