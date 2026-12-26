// The durable activity is a locator only. Views and one-use tokens are
// resolved by the authenticated host, never decoded from model output.
export interface MemoryChatTarget {
  threadId: string;
  runId: string;
  taskId: number;
  callId: string;
}

export type MemoryChatCommand =
  | "open"
  | "select"
  | "once"
  | "apply"
  | "cancel"
  | "confirm"
  | "retry"
  | "undo";

export interface MemoryChatRequest {
  target: MemoryChatTarget;
  token?: string;
  choice?: string;
}

export interface MemoryChatView {
  action: "remember" | "correct" | "forget" | "source";
  state:
    | "none"
    | "choose"
    | "scope"
    | "preview"
    | "done"
    | "failed"
    | "cancelled"
    | "undone"
    | "expired"
    | "source"
    | "missing";
  token?: string;
  choices?: Array<{ id: string; content: string }>;
  content?: string;
  affected?: string[];
  retained?: string[];
  changed?: boolean;
  retry?: "commit" | "undo";
  source?:
    | { type: "manual" }
    | {
        type: "conversation";
        threadId: string;
        userMessageId: string;
        title: string;
      };
}
