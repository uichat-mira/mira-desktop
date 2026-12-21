import { mcpServerSummary, McpClient, StreamableHttpTransport, type McpTransport } from "@earendil-works/pi-mcp";
import { parseToolAnnotations } from "@ui-chat-mira/core/tool-risk";
import { toExternalMcpToolDefinition, toProjectedTool } from "./external-tool-adapter.js";
import type { ExternalMcpDiscoveredTool } from "./external.js";

const MCP_PROTOCOL_VERSION = "2025-06-18";
export function createClient(timeoutMs: number) {
  return new McpClient({
    name: "Mira Desktop", version: "1.0.0", protocolVersion: MCP_PROTOCOL_VERSION,
    requestTimeoutMs: timeoutMs, connectTimeoutMs: timeoutMs,
  });
}

export async function negotiate(client: McpClient, transport: McpTransport) {
  if (transport instanceof StreamableHttpTransport) transport.setProtocolVersion(MCP_PROTOCOL_VERSION);
  await client.connect(transport);
  // Preserve the currently supported session-based product contract.
  // The newer stateless protocol can resend a tools/call with input/header
  // negotiation; it needs a separate side-effect safety verification.
  if (client.protocolVersion === "2026-07-28")
    throw new Error("Stateless MCP protocol is not yet admitted by Mira's invocation contract");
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
