import type { WorkspaceFileTarget } from "@ui-chat-mira/core";
import { get, post, put } from "@/shared/lib/request";
import type { ProposalTarget } from "./proposal-events";
import type { Timing } from "./timing";

export type Purpose = "reminder" | "report" | "morning" | "monitor";
export type Definition = Timing & {
  purpose: Purpose;
  title: string;
  instructions: string;
  workspace?: WorkspaceFileTarget;
  model?: string;
  notification: "local" | "silent";
};
export type ScheduleResult = {
  id: string;
  planId: string;
  title?: string;
  recordedAt: number;
  scheduledAt: number | null;
  reminder?: string;
  status: string;
  reason?: string;
  threadId: string | null;
  runId: string | null;
  delivery?: { event: string; status: string };
};
export type Plan = {
  id: string;
  version: number;
  state: "active" | "paused" | "ended";
  nextAt: number | null;
  definition: Definition;
  latest?: ScheduleResult;
  pending?: ScheduleResult;
};
export type AgendaItem = { planId: string; at: number } & (
  | { id: string; status: string; title?: string; manual: boolean }
  | { id?: never; status?: never; title?: never; manual?: never }
);
export type AgendaPage = { items: AgendaItem[]; truncated: boolean };
export const agenda = (from: number, to: number, signal: AbortSignal) =>
  get<AgendaPage>("/schedules/agenda", { params: { from, to }, signal });

export type Preview = { definition: Definition; upcoming: number[]; sourceKey?: string; reviewId?: string };
export type Action = "pause" | "resume" | "skip" | "end" | "run-now";
const path = (id: string) => "/schedules/" + encodeURIComponent(id);
export const overview = (signal: AbortSignal) =>
  get<Plan[]>("/schedules", { params: { view: "overview" }, signal });
export const preview = (
  definition: Definition,
  signal: AbortSignal,
  planId?: string,
  target?: ProposalTarget,
) =>
  target
    ? post<Preview>("/schedules/proposals/preview", { target, definition }, { signal })
    : post<Preview>("/schedules/preview", definition, { signal, params: planId ? { planId } : undefined });

export function save(
  { definition, sourceKey, reviewId }: Preview,
  requestId: string,
  editing: Plan | undefined,
  signal: AbortSignal,
  target?: ProposalTarget,
) {
  if (target)
    return post<Plan>(
      "/schedules/proposals/confirm",
      { target, definition, sourceKey, reviewId },
      { signal },
    );
  return editing
    ? put<Plan>(path(editing.id), { definition, sourceKey, version: editing.version }, { signal })
    : post<Plan>("/schedules", { definition, sourceKey, requestId }, { signal });
}
export function change(plan: Plan, action: Action, requestId: string, signal: AbortSignal) {
  return post(
    path(plan.id) + "/" + action,
    { version: plan.version, ...(action === "run-now" && { requestId }) },
    { signal },
  );
}
export function formatDate(value: number, language: string, timeZone: string, timeStyle: "short" | "medium" = "short") {
  return new Date(value).toLocaleString(language, {
    timeZone,
    dateStyle: "medium",
    timeStyle,
    hourCycle: "h23",
  });
}
