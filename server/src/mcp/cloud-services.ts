import { McpClient, StreamableHttpTransport, STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { normalizeDiscoveredTools } from "./client.js";

const channel = "mira:application-services:v1";
const version = STATELESS_PROTOCOL_VERSION;
const timeout = 12000;
type Port = Pick<NodeJS.Process, "on" | "off" | "send" | "connected">;
type Discovery = {
  id: string;
  binding: string;
  ownerId: number;
  expiresAt: number;
  endpoint: string;
  token: string;
};
type Entry = Pick<Discovery, "binding" | "ownerId" | "expiresAt"> & {
  abort: AbortController;
  timer: NodeJS.Timeout;
  tools?: ReturnType<typeof normalizeDiscoveredTools>;
};

async function discover(input: Discovery, signal: AbortSignal, fetcher: typeof fetch) {
  const endpoint = new URL(input.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Invalid service endpoint");
  }
  const client = new McpClient({
    name: "Mira Desktop", version: "1.0.0", protocol: version,
    connectTimeoutMs: timeout, requestTimeoutMs: timeout,
  });
  const transport = new StreamableHttpTransport({
    url: endpoint, headers: { Authorization: "Bearer " + input.token }, openGetStream: false,
    fetch(url, init) {
      if (String(url) !== endpoint.href || init?.method !== "POST" || Date.now() >= input.expiresAt) {
        throw new Error("Unexpected application request");
      }
      const signals = [signal, AbortSignal.timeout(timeout)];
      if (init.signal) signals.push(init.signal);
      return fetcher(url, { ...init, redirect: "error", signal: AbortSignal.any(signals) });
    },
  });
  try {
    const server = await client.connect(transport);
    if (server.protocolVersion !== version || !server.capabilities.tools) {
      throw new Error("Incompatible MCP capability");
    }
    const tools = await client.listTools({ signal });
    const normalized = normalizeDiscoveredTools("mira-id-" + input.binding, tools);
    if (normalized.length !== tools.length || normalized.some(tool => tool.name.length > 128) ||
        new Set(normalized.map(tool => tool.projectedCapabilityId)).size !== normalized.length ||
        JSON.stringify(normalized).includes(input.token)) {
      throw new Error("Invalid application tools");
    }
    return normalized;
  } finally {
    await client.close();
  }
}

// The managed child holds discovery metadata only. Nothing is added to the
// manual connector database or to an agent's callable tool set.
export function attachCloudServices(port: Port, fetcher = fetch) {
  const jobs = new Map<string, Entry>();

  function send(message: Record<string, unknown>) {
    if (port.connected) port.send?.({ channel, ...message });
  }

  function retire(id: string) {
    const entry = jobs.get(id);
    if (!entry) return;
    jobs.delete(id);
    clearTimeout(entry.timer);
    entry.abort.abort();
  }

  async function start(input: Discovery) {
    const { id, binding, ownerId, expiresAt } = input;
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !/^[a-f0-9]{64}$/.test(binding) ||
        !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 600000 ||
        !input.token || jobs.has(id)) return;
    const entry: Entry = { binding, ownerId, expiresAt, abort: new AbortController(),
      timer: setTimeout(() => retire(id), expiresAt - Date.now()).unref() };
    jobs.set(id, entry);
    try {
      const tools = await discover(input, entry.abort.signal, fetcher);
      if (jobs.get(id) !== entry || Date.now() >= expiresAt) return;
      entry.tools = tools;
      send({ type: "tools", id, names: tools.map(tool => tool.name) });
    } catch {
      if (jobs.get(id) !== entry) return;
      retire(id);
      // Do not forward transport errors, response bodies or request headers.
      send({ type: "failed", id });
    }
  }

  function onMessage(message: unknown) {
    if (!message || typeof message !== "object" || !("channel" in message) || message.channel !== channel ||
        !("id" in message) || typeof message.id !== "string" || !("type" in message)) return;
    if (message.type === "retire") retire(message.id);
    if (message.type === "discover") void start(message as Discovery & typeof message);
  }

  function dispose() {
    port.off("message", onMessage);
    port.off("disconnect", dispose);
    for (const id of jobs.keys()) retire(id);
  }

  port.on("message", onMessage);
  port.on("disconnect", dispose);
  send({ type: "ready", capability: { type: "mcp", version, transport: "streamable-http" } });
  return {
    dispose,
    toolsFor(ownerId: number, binding: string) {
      for (const entry of jobs.values()) {
        if (entry.ownerId === ownerId && entry.binding === binding && entry.expiresAt > Date.now()) return entry.tools;
      }
      return undefined;
    },
  };
}
