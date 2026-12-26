import { describe, expect, it, vi } from "vitest";
import type { McpTransport, JsonRpcMessage } from "@earendil-works/pi-mcp";
import { BuiltinMcp, builtinBinding } from "./builtin";
import { getToolImplementation } from "../harness/registry";
import type { ToolInvocationContext } from "../tools/core/definitions";

const id = "mcp:builtin~fixture:tool:find";
const session = () => ({profileId:"p",userId:1,threadId:"t"});

function fixture(names = ["find"]) {
  let receive: (message: JsonRpcMessage) => void;
  let close: () => void;
  const messages: string[] = [];
  const transport: McpTransport = {
    async start() {},
    async close() { close?.(); },
    onMessage(fn) { receive = fn; return () => {}; },
    onClose(fn) { close = fn; return () => {}; },
    onError() { return () => {}; },
    async send(message) {
      if (!("method" in message)) return;
      messages.push(message.method);
      if (!("id" in message) || message.method === "tools/call") return;
      const result = message.method === "initialize"
        ? { protocolVersion:"2025-06-18", capabilities:{tools:{}}, serverInfo:{name:"fixture",version:"1"} }
        : { tools:names.map(name => ({name, inputSchema:{type:"object"}})) };
      receive({jsonrpc:"2.0",id:message.id,result});
    },
  };
  const spec = {
    id:"builtin~fixture" as const, displayName:"Fixture", session, connect:async () => transport,
    check:async ():Promise<string | undefined> => undefined, failure:() => undefined,
  };
  return { spec, transport, messages };
}

describe("in-process MCP ownership", () => {
  it("times out a hanging check and ignores late success after replacement", async () => {
    const {spec} = fixture();
    const first = Promise.withResolvers<undefined>();
    spec.check = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const service = new BuiltinMcp(spec, 50);
    try {
      await service.setOwner("p");
      expect(service.view("p").state).toBe("timeout");
      expect(getToolImplementation(id)).toBeUndefined();
      await service.check();
      const binding = builtinBinding(id);
      expect(binding).toBeTruthy();
      first.resolve(undefined);
      await first.promise;
      expect(builtinBinding(id)).toBe(binding);
    } finally { await service.stop(); }
  });

  it("rejects normalized collisions and preserves another live owner's registration", async () => {
    const first = new BuiltinMcp(fixture().spec);
    const duplicate = new BuiltinMcp(fixture().spec);
    const ambiguous = new BuiltinMcp(fixture(["Find","find"]).spec);
    try {
      await ambiguous.setOwner("p");
      expect(ambiguous.view("p").state).toBe("protocol");
      await first.setOwner("p");
      const binding = builtinBinding(id);
      await duplicate.setOwner("p");
      expect(duplicate.view("p").state).toBe("conflict");
      expect(builtinBinding(id)).toBe(binding);
    } finally { await Promise.all([first.stop(), duplicate.stop(), ambiguous.stop()]); }
  });

  it("cancels on the wire, tolerates caller cancellation, and unregisters on disconnect", async () => {
    const {spec,transport,messages} = fixture();
    const service = new BuiltinMcp(spec);
    try {
      await service.setOwner("p");
      const controller = new AbortController();
      const ctx = {...session(), signal: controller.signal, args:{}} as ToolInvocationContext;
      const tool = getToolImplementation(id)!;
      const pending = tool.execute(ctx);
      await vi.waitFor(() => expect(messages).toContain("tools/call"));
      controller.abort();
      await expect(pending).rejects.toThrow();
      expect(messages).toContain("notifications/cancelled");
      expect(service.view("p").state).toBe("ready");
      await transport.close();
      expect(service.view("p").state).toBe("disconnected");
      expect(getToolImplementation(id)).toBeUndefined();
      await expect(tool.execute(ctx)).rejects.toThrow();
      expect(messages.filter(x => x === "tools/call")).toHaveLength(1);
    } finally { await service.stop(); }
  });
});
