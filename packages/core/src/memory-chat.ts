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

// The opaque token references exactly one original fragment and its current
// step. The client never supplies a role, revision, or text to be persisted.
export interface MemoryChatPreference {
  content: string;
  scope: "choose" | "persona" | "shared";
  state: "pending" | "done" | "once" | "cancelled" | "expired" | "undone" | "failed";
  token?: string;
  persona?: string;
  addressMode?: "inherit" | "none" | "custom";
  retry?: "commit" | "undo";
}

export interface MemoryChatView {
  preferences?: MemoryChatPreference[];
  action: "remember" | "correct" | "forget" | "source";
  state:
    | "none"
    | "choose"
    | "preferences"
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
  previousContent?: string;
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
