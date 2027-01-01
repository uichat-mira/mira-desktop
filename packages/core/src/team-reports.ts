// Read model for UChat. Credentials, the complete input and raw Pi entries remain on the host.
export interface TeamMemberReport {
  id: string;
  goal: string;
  mode: "conversation" | "selected" | "blind" | "task";
  executor?: "native" | "opencode";
  state:
    | "queued"
    | "running"
    | "returned"
    | "needs_input"
    | "failed"
    | "stopped";
  text?: string;
  updates?: string[];
  followUp?: string;
  externalSessionId?: string;
  issue?: "unconfirmed" | "execution_failed" | "expired";
  startedAt?: number;
  endedAt?: number;
  sources?: string[];
}

export interface TeamReport {
  id: string;
  threadId: string;
  origin: string;
  title?: string;
  createdAt: number;
  revision?: number;
  members: TeamMemberReport[];
  phase:
    | "queued"
    | "running"
    | "summarizing"
    | "ready"
    | "partial"
    | "needs_input"
    | "failed"
    | "stopped";
  body?: string;
  retryable?: boolean;
  deliveredAfter?: string;
  history?: {
    revision: number;
    body: string;
    deliveredAfter: string;
    phase: TeamReport["phase"];
  }[];
}

export type TeamControl =
  | { action: "stop" | "resume" | "retry"; revision: number }
  | { action: "reply"; revision: number; memberId: string; text: string };
