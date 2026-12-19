import type { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpTransport, JsonRpcMessage } from "@earendil-works/pi-mcp";

export function inMemoryTransport(
  endpoint: Pick<
    InMemoryTransport,
    "start" | "close" | "send" | "onmessage" | "onerror" | "onclose"
  >,
): McpTransport {
  return {
    start: () => endpoint.start(),
    close: () => endpoint.close(),
    send(message, options) {
      options?.signal?.throwIfAborted();
      return endpoint.send(message as Parameters<typeof endpoint.send>[0]);
    },
    onMessage(listener) {
      endpoint.onmessage = (message) => listener(message as JsonRpcMessage);
      return () => {
        endpoint.onmessage = undefined;
      };
    },
    onError(listener) {
      endpoint.onerror = listener;
      return () => {
        endpoint.onerror = undefined;
      };
    },
    onClose(listener) {
      endpoint.onclose = listener;
      return () => {
        endpoint.onclose = undefined;
      };
    },
  };
}
