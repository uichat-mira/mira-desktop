import { McpClient, StreamableHttpTransport, STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { randomUUID } from "node:crypto";
import { createInvocationInputHash } from "../agent/approval-fingerprint.js";
import { connectorSummary, normalizeDiscoveredTools, projectTool, type McpReply } from "./client.js";

export class UncertainCloudCall extends Error {}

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
  label: string;
  scopes: string[];
  allowAgent: boolean;
};
type Entry = Pick<Discovery, "binding" | "ownerId" | "expiresAt"> & {
  abort: AbortController;
  permission?: AbortController;
  offer?: () => void;
  timer: NodeJS.Timeout;
  tools?: ReturnType<typeof normalizeDiscoveredTools>;
};

type Tool = ReturnType<typeof normalizeDiscoveredTools>[number] & { definitionHash: string };
type Operation = {
  tool: Tool;
  args?: Record<string, unknown>;
  verify: () => void;
  sent: boolean;
};

export type CloudTool = {
  definition: ReturnType<typeof projectTool>;
  fingerprint: string;
  name: string;
  origin: string;
  scopes: string[];
  signal: AbortSignal;
  current: () => boolean;
  check: (verify: () => void, signal?: AbortSignal) => Promise<void>;
  invoke: (args: Record<string, unknown>, verify: () => void, signal?: AbortSignal) => Promise<McpReply | undefined>;
};

// Only the managed child publishes offers. They are never global Harness
// implementations, manual MCP connections or entries in the tools database.
const offers = new Map<CloudTool, number>();
export function cloudToolsFor(ownerId: number) {
  return [...offers].filter(([tool, owner]) => owner === ownerId && tool.current()).map(([tool]) => tool);
}

async function discover(input: Discovery, signal: AbortSignal, fetcher: typeof fetch, operation?: Operation) {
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
      // A continuation, SDK retry or second POST must not repeat the action.
      if (operation?.sent) throw Error("Execution outcome unknown");
      if (JSON.parse(String(init.body)).method === "tools/call") {
        if (!operation?.args) throw Error("Unexpected call");
        operation.verify();
        signal.throwIfAborted();
        operation.sent = true;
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
    const normalized = normalizeDiscoveredTools("mira-id-" + input.binding, tools).map((tool, index) => ({
      ...tool, definitionHash: createInvocationInputHash({ definition: tools[index] }),
    }));
    if (normalized.length !== tools.length || normalized.some((tool, i) => tool.name !== tools[i]?.name ||
        !/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name)) ||
        new Set(normalized.map(tool => tool.projectedCapabilityId)).size !== normalized.length ||
        JSON.stringify(normalized).includes(input.token)) {
      throw new Error("Invalid application tools");
    }
    let reply: McpReply | undefined;
    if (operation) {
      const live = normalized.find(t => t.name === operation.tool.name);
      if (live?.definitionHash !== operation.tool.definitionHash) {
        throw Error("Service definition changed");
      }
      if (operation.args) {
        reply = await client.callTool(live.name, operation.args, { signal });
        if (JSON.stringify(reply).includes(input.token)) reply = undefined;
      }
    }
    return { normalized, reply };
  } finally {
    await client.close();
  }
}

// The short ticket stays in this private IPC job until withdrawal or expiry.
export function attachCloudServices(port: Port, fetcher = fetch) {
  const jobs = new Map<string, Entry>();
  const confirmations = new Map<string, { id: string; resolve: () => void }>();

  async function confirm(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const requestId = randomUUID();
    let stop: () => void;
    try {
      await new Promise<void>((resolve, reject) => {
        stop = () => reject(Error("Service authorization expired"));
        signal.addEventListener("abort", stop, { once: true });
        confirmations.set(requestId, { id, resolve });
        send({ type: "check", id, requestId });
      });
    } finally {
      confirmations.delete(requestId);
      signal.removeEventListener("abort", stop!);
    }
  }

  function send(message: Record<string, unknown>) {
    if (port.connected) port.send?.({ channel, ...message });
  }

  function retire(id: string) {
    const entry = jobs.get(id);
    if (!entry) return;
    jobs.delete(id);
    clearTimeout(entry.timer);
    entry.abort.abort();
    entry.permission?.abort();
  }

  function publish(input: Discovery, entry: Entry, tools: Tool[]) {
    const { id, binding, ownerId, expiresAt } = input;
    if (!entry.permission || !input.label || !Array.isArray(input.scopes)) return;
    const { signal } = entry.permission;
    const generation = randomUUID();
    const current = () => !signal.aborted && jobs.get(id) === entry && Date.now() < expiresAt;
    const server = { id: "mira-id-" + binding, displayName: input.label };
    const summary = connectorSummary(input.label + " · " + input.scopes.join(", "));
    const published = tools.map(tool => {
      async function run(verify: () => void, cancellation?: AbortSignal, args?: Record<string, unknown>) {
        const active = AbortSignal.any([signal, AbortSignal.timeout(timeout), ...(cancellation ? [cancellation] : [])]);
        const op = { tool, args, sent: false, verify() {
          if (!current()) throw Error("Expired service");
          verify();
        } };
        try {
          op.verify();
          await confirm(id, active);
          op.verify();
          const result = await discover(input, active, fetcher, op);
          op.verify();
          return result.reply;
        } catch {
          if (op.sent) throw new UncertainCloudCall();
          throw Error("Service or permission changed");
        }
      }
      const definition = projectTool(server, tool, summary);
      definition.description = server.displayName + " · " + tool.name + " — " + definition.description;
      return {
        definition,
        fingerprint: createInvocationInputHash({ binding, generation, definitionHash: tool.definitionHash }),
        name: tool.name, origin: new URL(input.endpoint).origin, scopes: input.scopes,
        current, signal, invoke: (args, verify, cancel) => run(verify, cancel, args),
        check: async (verify, cancel) => { await run(verify, cancel); },
      } satisfies CloudTool;
    });
    for (const offer of published) offers.set(offer, ownerId);
    signal.addEventListener("abort", () => {
      for (const offer of published) offers.delete(offer);
    }, { once: true });
  }

  async function start(input: Discovery) {
    const { id, binding, ownerId, expiresAt } = input;
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !/^[a-f0-9]{64}$/.test(binding) ||
        !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 600000 ||
        !input.token || jobs.has(id)) return;
    const entry: Entry = { binding, ownerId, expiresAt, abort: new AbortController(),
      timer: setTimeout(() => retire(id), expiresAt - Date.now()).unref() };
    jobs.set(id, entry);
    entry.abort.signal.addEventListener("abort", () => { input.token = ""; }, { once: true });
    if (input.allowAgent === true) entry.permission = new AbortController();
    try {
      const { normalized: tools } = await discover(input, entry.abort.signal, fetcher);
      if (jobs.get(id) !== entry || Date.now() >= expiresAt) return;
      entry.tools = tools;
      entry.offer = () => publish(input, entry, tools);
      entry.offer();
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
    if (message.type === "confirmed" && "requestId" in message && typeof message.requestId === "string") {
      const pending = confirmations.get(message.requestId);
      if (pending?.id === message.id) pending.resolve();
    }
    const entry = jobs.get(message.id);
    if (entry && message.type === "permission" && "allowAgent" in message) {
      if (message.allowAgent !== true) {
        entry.permission?.abort();
        entry.permission = undefined;
      } else if (!entry.permission) {
        entry.permission = new AbortController();
        entry.offer?.();
      }
    }
    if (message.type === "retire") retire(message.id);
    if (message.type === "discover") void start({ ...message } as Discovery & typeof message);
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
