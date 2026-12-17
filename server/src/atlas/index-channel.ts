import type { AtlasErrorCode, EmbeddingDescriptor } from "@ui-chat-mira/atlas";

export interface IndexInput {
  dbPath: string;
  descriptor: EmbeddingDescriptor;
  cancelled: Int32Array;
}

// The native driver awaits one bounded batch at a time. Never send provider
// credentials, provider exceptions, or an entire generation over this port.
export type ToHost =
  | { kind: "embed"; texts: string[] }
  | { kind: "done"; ran: boolean }
  | { kind: "failed"; code: AtlasErrorCode };

export type ToIndex =
  | { kind: "vectors"; vectors: Float32Array[]; requests: number; sent: number }
  | { kind: "failed" }
  | { kind: "cancel" };
