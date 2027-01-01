import { toolPageBudget } from "../tools/core/model-page.js";
import type { DocumentSource } from "@ui-chat-mira/core/durable-events";
import { randomUUID } from "node:crypto";
import type { McpClient, McpTransport } from "@earendil-works/pi-mcp";
import { getToolImplementation, registerTool, unregisterTool } from "../harness/registry.js";
import type { ToolImplementation, ToolInvocationContext, ToolPolicyMetadata } from "../tools/core/definitions.js";
import { connectorSummary, createClient, negotiate, normalizeDiscoveredTools, projectTool, toolResult, type McpReply } from "./client.js";

type Session = { profileId: string; userId: number; threadId: string };
type Connector = {
  id: `builtin~${string}`;
  displayName: string;
  description?: string;
  connect(): Promise<McpTransport>;
  check(client: McpClient, tools: Awaited<ReturnType<McpClient["listTools"]>>, signal: AbortSignal): Promise<string | undefined>;
  failure(reply: McpReply): string | undefined;
  sources?(text: string): DocumentSource[];
  projectText?(text: string): string;
  session(): Session | undefined;
  available?(): boolean;
  policy?(tool: ReturnType<typeof normalizeDiscoveredTools>[number]): ToolPolicyMetadata;
  deliver?(context: ToolInvocationContext, reply: McpReply): void;
  requestTimeoutMs?: number;
};
export type BuiltinScope = {
  userId:number;
  threadId:string;
  channelAccess?:{ id:string; audience:string };
};
type Entry = {
  sources?: Connector["sources"];
  implementation: ToolImplementation;
  binding(scope?: BuiltinScope): string | undefined;
  visible?(scope: BuiltinScope): boolean;
};
const entries = new Map<string, Entry>();
export const builtinSources = (id: string, text: string) => entries.get(id)?.sources?.(text);
export const builtinBinding = (id: string, scope?: BuiltinScope) => entries.get(id)?.binding(scope);
export const eligibleBuiltins = (scope?: BuiltinScope) => Array.from(entries.values())
  .filter(entry => (!entry.visible || (scope && entry.visible(scope))) && entry.binding(scope))
  .map(entry => entry.implementation.definition);

// In-process connectors and MCP clients share the registry and the same
// revocable binding. A local CLI needs no background transport or listener.
export function registerBuiltinTool(entry: Entry) {
  const { implementation } = entry;
  const { id } = implementation.definition;
  if (!id.startsWith("mcp:builtin~") || entries.has(id) || getToolImplementation(id))
    throw Error("Invalid or conflicting builtin tool");
  entries.set(id,entry);
  registerTool(implementation);
  return () => {
    if (entries.get(id) !== entry) return;
    entries.delete(id);
    if (getToolImplementation(id) === implementation) unregisterTool(id);
  };
}

export class BuiltinMcp {
  private state = "stopped";
  get status() { return this.state; }
  private live?: { client: McpClient; abort: AbortController };
  private owner?: string;
  private readonly registrations = new Set<() => void>();
  constructor(private readonly spec: Connector, private readonly timeoutMs = 5000) {}

  view(profile: string) {
    return { state: this.state, agentEnabled: this.owner === profile };
  }

  async setOwner(profile?: string) {
    this.owner = profile;
    await this.check();
  }

  stop(state = "stopped") {
    this.state = state;
    const old = this.live;
    this.live = undefined;
    for (const remove of this.registrations) remove();
    this.registrations.clear();
    old?.abort.abort();
    return old?.client.close().catch(() => undefined);
  }

  async check() {
    void this.stop("checking");
    const client = createClient(this.spec.requestTimeoutMs ?? 30000);
    const live = this.live = { client, abort: new AbortController() };
    const { signal } = live.abort;
    client.onClose(() => {
      if (this.live === live) void this.stop("disconnected");
    });
    const deadline = performance.now() + this.timeoutMs;
    const timer = setTimeout(() => {
      if (this.live === live) void this.stop("timeout");
    }, this.timeoutMs);
    const open = async () => {
      const transport = await this.spec.connect();
      if (signal.aborted) return transport.close();
      await negotiate(client, transport);
      const tools = await client.listTools({ signal });
      const discovered = normalizeDiscoveredTools(this.spec.id, tools);
      const ids = new Set(discovered.map(t => t.projectedCapabilityId));
      if (!ids.size || ids.size !== tools.length || [...ids].some(id => id.endsWith(":")))
        throw Error("Invalid MCP discovery");
      const failure = await this.spec.check(client, tools, signal);
      if (signal.aborted) return;
      if (performance.now() >= deadline) return this.stop("timeout");
      if (failure) return this.stop(failure);
      if ([...ids].some(id => getToolImplementation(id) || entries.has(id))) return this.stop("conflict");
      this.state = "ready";
      if (!this.owner) return;
      const binding = randomUUID();
      const summary = connectorSummary(this.spec.description, client.instructions);
      for (const tool of discovered) {
        const id = tool.projectedCapabilityId;
        const authorized = (context?: ToolInvocationContext) => {
          if (this.live !== live || this.spec.available?.() === false || getToolImplementation(id) !== implementation) return false;
          const session = this.spec.session();
          return session && session.profileId === this.owner &&
            (!context || (session.threadId === context.threadId && session.userId === context.userId));
        };
        const implementation: ToolImplementation = {
          definition: {
            ...projectTool(this.spec, tool, summary),
            ...(this.spec.policy ? { capabilities: this.spec.policy(tool) } : {}),
          },
          execute: async context => {
            if (!authorized(context)) throw Error("MCP access denied");
            const active = AbortSignal.any([signal, context.signal]);
            active.throwIfAborted();
            let reply: McpReply;
            try {
              reply = await client.callTool(tool.name, context.args, { signal: active });
            } catch {
              if (!active.aborted) void this.stop("disconnected");
              throw Error("MCP call interrupted");
            }
            active.throwIfAborted();
            if (!authorized(context)) throw Error("MCP access denied");
            let fault;
            try { fault = this.spec.failure(reply); }
            catch { fault = "host"; }
            if (fault) {
              void this.stop(fault);
              throw Error("MCP self-check required");
            }
            if (!reply.isError) this.spec.deliver?.(context, reply);
            const result = toolResult(this.spec.id, tool.name, reply);
            const block = result.content[0];
            // Only the model copy is paged. Tool Lab, diagnostics and the
            // original structured MCP result retain their own contracts.
            if (!reply.isError && this.spec.projectText && toolPageBudget.getStore() &&
                result.content.length === 1 && block?.type === "text") {
              result.content = [{ ...block, text: this.spec.projectText(block.text) }];
            }
            return result;
          },
        };
        this.registrations.add(registerBuiltinTool({
          sources: this.spec.sources, implementation, binding: () => authorized() ? binding : undefined,
        }));
      }
    };
    try {
      await Promise.race([open(), new Promise<void>(resolve =>
        signal.addEventListener("abort", () => resolve(), { once: true }))]);
    } catch {
      if (!signal.aborted) void this.stop("protocol");
    } finally {
      clearTimeout(timer);
    }
  }
}
