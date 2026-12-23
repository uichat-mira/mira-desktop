import {
  discoverExternalMcpServer,
  updateExternalMcpAccess,
  updateExternalMcpEnabled,
  type ExternalMcpServerRecord,
} from "@/shared/api/tools";

// Legacy installs can be connected without a grant. Never grant on load or refresh.
export const isConnectorEnabled = (server: ExternalMcpServerRecord) =>
  server.enabled && server.agentEnabled;

export async function enableConnector(id: string) {
  // Discovery negotiates the session and lists tools. Keep stale tools unavailable
  // until this succeeds, including when resuming a previously disabled server.
  const server = await discoverExternalMcpServer(id);
  if (!server.agentEnabled) await updateExternalMcpAccess(id, true);
  if (!server.enabled) await updateExternalMcpEnabled(id, true);
}
