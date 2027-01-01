// Read model for UChat. Execution input, credentials and raw Pi events stay on the host.
export interface TeamMemberReport {
  id: string;
  goal: string;
  mode: "conversation" | "selected" | "blind" | "task";
  state: "queued" | "running" | "returned" | "needs_input" | "failed";
  text?: string;
  startedAt?: number;
  endedAt?: number;
  sources?: string[];
}

export interface TeamReport {
  id: string;
  threadId: string;
  origin: string;
  createdAt: number;
  members: TeamMemberReport[];
  phase: "queued" | "running" | "summarizing" | "ready" | "partial" | "needs_input" | "failed";
  body?: string;
  deliveredAfter?: string;
}
