import { McpClient, StreamableHttpTransport, STATELESS_PROTOCOL_VERSION } from "@earendil-works/pi-mcp";
import { AsyncLocalStorage } from "node:async_hooks";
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
type Entry = {
  input: Discovery;
  client: McpClient;
  abort: AbortController;
  permission?: AbortController;
  offer?: () => void;
  timer: NodeJS.Timeout;
  tools?: ReturnType<typeof normalizeDiscoveredTools>;
};

type Tool = ReturnType<typeof normalizeDiscoveredTools>[number] & { definitionHash: string };
type Operation = {
  signal: AbortSignal;
  verify: () => void;
  sent: boolean;
};

export type CloudTool = {
  definition: ReturnType<typeof projectTool>;
  fingerprint: string;
  name: string;
  origin: string;
  scopes: string[];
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

// Pi owns one stateless client per active service. Each concurrent dispatch
// has its own cancellation and single-send guard, including SDK retries.
const dispatch = new AsyncLocalStorage<Operation>();
function connect(input: Discovery, signal: AbortSignal, fetcher: typeof fetch) {
  const endpoint = new URL(input.endpoint);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Invalid service endpoint");
  }
  const client = new McpClient({
    name: "Mira Desktop", version: "1.0.0", protocol: version,
    connectTimeoutMs: timeout, requestTimeoutMs: timeout,
  });
  const transport = new StreamableHttpTransport({
    url: endpoint, openGetStream: false,
    fetch(url, init) {
      if (String(url) !== endpoint.href || init?.method !== "POST" || Date.now() >= input.expiresAt) {
        throw new Error("Unexpected application request");
      }
      // A continuation, SDK retry or second POST must not repeat the action.
      const operation = dispatch.getStore();
      if (operation?.sent) throw Error("Execution outcome unknown");
      if (JSON.parse(String(init.body)).method === "tools/call") {
        if (!operation) throw Error("Unexpected call");
        operation.verify();
        operation.signal.throwIfAborted();
        operation.sent = true;
      }
      const signals = [signal, AbortSignal.timeout(timeout)];
      if (init.signal) signals.push(init.signal);
      if (operation) signals.push(operation.signal);
      const headers = new Headers(init.headers);
      headers.set("Authorization", "Bearer " + input.token);
      return fetcher(url, { ...init, headers, redirect: "error", signal: AbortSignal.any(signals) });
    },
  });
  return { client, server: client.connect(transport) };
}

async function listTools(client: McpClient, input: Discovery, signal: AbortSignal) {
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
  return normalized;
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
    void entry.client.close().catch(() => {});
  }

  function publish(input: Discovery, entry: Entry, tools: Tool[]) {
    const { id, binding, ownerId } = input;
    if (!entry.permission || !input.label || !Array.isArray(input.scopes)) return;
    const { signal } = entry.permission;
    const generation = randomUUID();
    const current = () => !signal.aborted && jobs.get(id) === entry && Date.now() < input.expiresAt;
    const server = { id: "mira-id-" + binding, displayName: input.label };
    const summary = connectorSummary(input.label + " · " + input.scopes.join(", "));
    const published = tools.map(tool => {
      async function run(verify: () => void, cancellation?: AbortSignal, args?: Record<string, unknown>) {
        const active = AbortSignal.any([signal, AbortSignal.timeout(timeout), ...(cancellation ? [cancellation] : [])]);
        const op = { signal: active, sent: false, verify() {
          if (!current()) throw Error("Expired service");
          verify();
        } };
        try {
          op.verify();
          await confirm(id, active);
          op.verify();
          // Once dispatched, a result is already bound to the checked
          // definition. Only the grant needs rechecking before disclosure.
          if (!args) return;
          const live = (await listTools(entry.client, input, active)).find(t => t.name === tool.name);
          if (live?.definitionHash !== tool.definitionHash) {
            // Renewal preserves a live client. Drop stale registrations so
            // the next run can discover the new contract without replaying.
            if (current()) expire(input);
            throw Error("Service definition changed");
          }
          const credential = input.token;
          const reply = await dispatch.run(op, () => entry.client.callTool(tool.name, args, { signal: active }));
          op.verify();
          const body = JSON.stringify(reply);
          if (!body.includes(credential) && !body.includes(input.token)) return reply;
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
        current, invoke: (args, verify, cancel) => run(verify, cancel, args),
        check: async (verify, cancel) => { await run(verify, cancel); },
      } satisfies CloudTool;
    });
    for (const offer of published) offers.set(offer, ownerId);
    signal.addEventListener("abort", () => {
      for (const offer of published) offers.delete(offer);
    }, { once: true });
  }

  function expire(input: Discovery) {
    retire(input.id);
    send({ type: "expired", id: input.id });
  }

  function expiry(input: Discovery) {
    return setTimeout(() => expire(input), input.expiresAt - Date.now()).unref();
  }

  async function start(input: Discovery) {
    const { id, binding, ownerId, expiresAt } = input;
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !/^[a-f0-9]{64}$/.test(binding) ||
        !Number.isFinite(expiresAt) || expiresAt <= Date.now() || expiresAt > Date.now() + 600000 ||
        !input.token || jobs.has(id)) return;
    const abort = new AbortController();
    let connection: ReturnType<typeof connect>;
    try { connection = connect(input, abort.signal, fetcher); }
    catch { send({ type: "failed", id }); return; }
    const { client, server } = connection;
    const entry: Entry = { input, client, abort, timer: expiry(input) };
    jobs.set(id, entry);
    entry.abort.signal.addEventListener("abort", () => { input.token = ""; }, { once: true });
    if (input.allowAgent === true) entry.permission = new AbortController();
    try {
      const info = await server;
      if (info.protocolVersion !== version || !info.capabilities.tools) throw Error("Incompatible MCP capability");
      const tools = await listTools(client, input, abort.signal);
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
    if (entry && message.type === "renew" && "binding" in message && message.binding === entry.input.binding &&
        "token" in message && typeof message.token === "string" && message.token &&
        "expiresAt" in message && typeof message.expiresAt === "number" &&
        entry.input.expiresAt > Date.now() && message.expiresAt > entry.input.expiresAt &&
        message.expiresAt <= Date.now() + 600000) {
      clearTimeout(entry.timer);
      entry.input.token = message.token;
      entry.input.expiresAt = message.expiresAt;
      entry.timer = expiry(entry.input);
    }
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
        if (entry.input.ownerId === ownerId && entry.input.binding === binding && entry.input.expiresAt > Date.now()) return entry.tools;
      }
      return undefined;
    },
  };
}
