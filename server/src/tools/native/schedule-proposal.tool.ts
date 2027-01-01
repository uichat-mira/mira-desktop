import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolImplementation } from "@/tools/core/definitions";
import { proposalAuthor } from "@/schedules/proposal-authority";
import { currentLocalChatSession } from "@/services/chujie-observation.service";

export const PROPOSE_SCHEDULE = "schedule_proposal";
type Call = { userId: number; threadId: string; runId: string; taskId: number; callId: string };

// Only the native Main registration supplies this identity. Model arguments,
// HTTP tool calls, MCP and child conversations cannot populate this scope.
export const scheduleProposalCall = new AsyncLocalStorage<Call>();
export const proposalReadiness = () => currentLocalChatSession()
  ? { state: "ready" as const, reason: "Local chat session." }
  : { state: "unavailable" as const, reason: "Requires an authenticated local conversation." };

const instant = { type: "string", description: "Local ISO timestamp with seconds and the actual UTC offset, e.g. 2027-01-01T18:00:00+08:00." };

export const scheduleProposalTool: ToolImplementation = {
  definition: {
    id: PROPOSE_SCHEDULE, domain: "schedule", source: "internal", mode: "sync",
    title: "Propose a scheduled task",
    description: "Draft a local reminder, report, morning briefing or file monitor for the owner's explicit review. Ask for missing times or ambiguous offsets first. Never schedule automatically. Never include chat history, credentials, paths or tool permissions. The owner chooses a file in the dialog.",
    tags: ["schedule", "reminder", "recurring", "定时任务", "提醒", "周报"],
    capabilities: { sideEffect: "local-write", requiresApproval: false, networkAccess: false },
    behavior: { readOnly: false, destructive: false, idempotent: false, openWorld: false },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["title", "instructions", "purpose", "rule"],
      properties: {
        title: { type: "string", minLength: 1, maxLength: 160 },
        instructions: { type: "string", minLength: 1, maxLength: 16000, description: "Standalone instructions for a new conversation, or the reminder text." },
        purpose: { type: "string", enum: ["reminder", "morning", "report", "monitor"] },
        requiresFile: { type: "boolean", description: "Require the owner to choose one read-only file. Always required for monitors." },
        notification: { type: "string", enum: ["local", "silent"] },
        deadline: { ...instant, description: "Optional one-shot catch-up deadline with UTC offset." },
        rule: {
          type: "object", additionalProperties: false, required: ["kind", "zone", "start"],
          properties: {
            kind: { type: "string", enum: ["once", "interval", "calendar"] },
            zone: { type: "string", description: "IANA time zone, e.g. Asia/Shanghai" },
            start: instant,
            everyMs: { type: "integer", minimum: 60000, description: "Fixed interval only, milliseconds." },
            frequency: { type: "string", enum: ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"], description: "Required for calendar only." },
            every: { type: "integer", minimum: 1, maximum: 365, description: "Calendar frequency multiplier." },
            weekdays: { type: "array", items: { type: "string", enum: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] }, description: "WEEKLY only." },
            exclude: { type: "array", items: { type: "string" }, description: "Calendar only, YYYY-MM-DD dates." },
            count: { type: "integer", minimum: 1, maximum: 10000, description: "Calendar only." },
            until: { ...instant, description: "Optional recurring schedule end with UTC offset." },
          },
        },
      },
    },
  },
  async execute({ userId, threadId, args, signal }) {
    const call = scheduleProposalCall.getStore();
    if (!call || call.threadId !== threadId || call.userId !== userId)
      throw Error("A scheduled task draft requires its original local chat invocation.");
    const { createScheduleProposal } = await import("@/schedules/proposal");
    const author = proposalAuthor(call);
    if (!author || signal.aborted) throw Error("The local scheduling session is no longer active.");
    await createScheduleProposal({
      owner: call.userId, ...author, threadId: call.threadId, runId: call.runId,
      taskId: call.taskId, callId: call.callId, draft: args,
    });
    return { content: [{ type: "text", text: "Draft ready for owner review. No schedule has been created. Ask the owner to review and confirm in the desktop app." }] };
  },
};
