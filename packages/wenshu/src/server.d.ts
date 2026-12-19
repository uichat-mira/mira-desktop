import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'

export function createWenshuServer(options: {
  root: string | (() => string)
  python?: string
}): McpServer
export const runtimeDirectory: string
export function checkWenshu(
  python: string,
  signal: AbortSignal,
): Promise<string | undefined>
