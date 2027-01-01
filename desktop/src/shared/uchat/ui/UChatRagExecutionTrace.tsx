import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  LoaderCircle,
} from "lucide-react";
import {
  getDisplayExecutionStep,
  normalizeInlineText,
  summarizeRagProgress,
  type UChatExecutionProgressDetail,
} from "./executionParsers";
import type { RagNodeLike } from "./ragTypes";
import {
  getDisplayExecutionSteps,
  getLatestSubAgentTraceTitle,
  getLatestSubAgentWorkingState,
  isSubAgentTraceStep,
  type SubAgentWorkingState,
} from "./subAgentTrace";
import "./UChatExecutionTrace.css";

type ApprovalTraceState = "waiting_approval" | "running" | null;
type AgentTraceStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_user"
  | "completed"
  | "failed"
  | "blocked"
  | "cancelled";

type InnerStatusDisplay =
  | { kind: "subagent"; state: SubAgentWorkingState }
  | { kind: "status"; text: string };

const getStepDetailString = (step: RagNodeLike, key: string) => {
  const value = step.details?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
};

const getApprovalTraceState = (
  steps: RagNodeLike[],
  agentStatus?: AgentTraceStatus,
): ApprovalTraceState => {
  if (agentStatus === "waiting_approval") return "waiting_approval";
  if (agentStatus === "queued" || agentStatus === "running") return "running";
  if (agentStatus) return null;

  // Legacy fallback for persisted messages that predate explicit Agent status.
  const hasTerminalState = steps.some(
    (step) =>
      step.phase === "error" ||
      (step.phase === "done" &&
        (step.nodeType === "generate" || step.nodeType === "evaluate")),
  );
  if (hasTerminalState) return null;

  const resumeSteps = steps.filter(
    (step) => step.details?.resumedFromApproval === true,
  );
  const resumedToolCallIds = new Set(
    resumeSteps
      .map((step) => getStepDetailString(step, "toolCallId"))
      .filter((value): value is string => Boolean(value)),
  );
  const approvalWaitSteps = steps.filter(
    (step) =>
      step.nodeType === "approval" &&
      step.phase === "done" &&
      (typeof step.details?.approvalId === "string" ||
        step.summary?.includes("审批等待") === true),
  );

  const hasUnresolvedApproval = approvalWaitSteps.some((step) => {
    const toolCallId = getStepDetailString(step, "toolCallId");
    return !toolCallId || !resumedToolCallIds.has(toolCallId);
  });
  if (hasUnresolvedApproval) return "waiting_approval";
  if (resumeSteps.length > 0) return "running";
  return approvalWaitSteps.length > 0 ? "waiting_approval" : null;
};

const getLatestPlannerThought = (steps: RagNodeLike[]) => {
  const plannerStep = [...steps]
    .reverse()
    .find((step) => step.nodeType === "plan" && step.phase === "done");
  if (!plannerStep) return null;

  const thought = getStepDetailString(plannerStep, "plannerThought");
  const reason = getStepDetailString(plannerStep, "reason");
  const text = thought || reason || plannerStep.summary;
  return text ? normalizeInlineText(text) : null;
};

const getPlannerStartingThought = (step: RagNodeLike) => {
  const latestEvidenceSummary = getStepDetailString(
    step,
    "latestEvidenceSummary",
  );
  return latestEvidenceSummary
    ? "我正在根据刚刚拿到的结果判断下一步怎么做。"
    : "我正在梳理你的目标，判断这一轮先做什么。";
};

const getAgentInnerStatus = (
  steps: RagNodeLike[],
  approvalTraceState: ApprovalTraceState,
) => {
  const hasFinishedAnswer = steps.some(
    (step) =>
      step.phase === "done" &&
      (step.nodeType === "generate" || step.nodeType === "evaluate"),
  );
  const hasFailed = steps.some((step) => step.phase === "error");
  if (hasFinishedAnswer || hasFailed) return null;

  const plannerThought = getLatestPlannerThought(steps);
  const activeStep = [...steps].reverse().find((step) => step.phase === "start");
  const activePlannerThought = activeStep
    ? getStepDetailString(activeStep, "plannerThought")
    : null;

  if (activePlannerThought) return normalizeInlineText(activePlannerThought);
  if (activeStep?.nodeType === "plan") return getPlannerStartingThought(activeStep);
  if (activeStep?.nodeType === "generate" && plannerThought) return plannerThought;

  if (activeStep) {
    const display = getDisplayExecutionStep(activeStep);
    const activeText = display.summary || activeStep.summary;
    if (activeText) return normalizeInlineText(activeText);
  }

  if (approvalTraceState === "waiting_approval" && plannerThought) {
    return `${plannerThought}，等你确认后继续。`;
  }
  if (plannerThought) return plannerThought;

  const latestMeaningfulStep = [...steps]
    .reverse()
    .find(
      (step) =>
        step.phase === "done" &&
        step.nodeType !== "approval" &&
        Boolean(step.summary),
    );
  return latestMeaningfulStep?.summary
    ? normalizeInlineText(latestMeaningfulStep.summary)
    : null;
};

const isTerminalWorkingState = (state: SubAgentWorkingState) =>
  state.phase === "completed" ||
  state.phase === "failed" ||
  state.phase === "blocked";

function SubAgentWorkingStateView({ state }: { state: SubAgentWorkingState }) {
  return (
    <div
      data-testid="subagent-working-state"
      data-subagent-run-id={state.runId}
      className="flex items-start gap-2 px-1 text-[13px] leading-5 text-text-secondary"
    >
      <span
        className={`mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70 ${
          isTerminalWorkingState(state) ? "" : "animate-pulse"
        }`}
        aria-hidden="true"
      />
      <div className="min-w-0 space-y-1 break-words">
        {state.currentJudgement ? <p>{state.currentJudgement}</p> : null}
        <p className="text-text-primary/90">{state.currentAction}</p>
        {state.nextAction ? (
          <p className="text-text-tertiary">接下来：{state.nextAction}</p>
        ) : null}
        {state.blockingReason ? (
          <p className="text-warning-text">阻塞：{state.blockingReason}</p>
        ) : null}
      </div>
    </div>
  );
}

// UChatExecutionTrace renders the inline execution progress and persistent
// subAgent working-state region above the assistant message body.
export function UChatExecutionTrace({
  messageId,
  steps,
  agentStatus,
  answerTextVisible = false,
  onOpenDetail,
}: {
  messageId?: string;
  steps: RagNodeLike[];
  agentStatus?: AgentTraceStatus;
  answerTextVisible?: boolean;
  onOpenDetail: (detail: UChatExecutionProgressDetail) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const displaySteps = getDisplayExecutionSteps(steps);
  const workingState = getLatestSubAgentWorkingState(steps);
  const approvalTraceState = getApprovalTraceState(displaySteps, agentStatus);
  const fallbackInnerStatus = workingState
    ? null
    : getAgentInnerStatus(displaySteps, approvalTraceState);
  const candidateInnerDisplay: InnerStatusDisplay | null = workingState
    ? { kind: "subagent", state: workingState }
    : fallbackInnerStatus
      ? { kind: "status", text: fallbackInnerStatus }
      : null;
  const hasFailed = displaySteps.some((step) => step.phase === "error");
  const latestGenerateStep = [...displaySteps]
    .reverse()
    .find((step) => step.nodeType === "generate");
  const stableMessageIdRef = useRef(messageId);
  const stableInnerDisplayRef = useRef<InnerStatusDisplay | null>(null);

  if (stableMessageIdRef.current !== messageId) {
    stableMessageIdRef.current = messageId;
    stableInnerDisplayRef.current = null;
  }

  if (candidateInnerDisplay) {
    stableInnerDisplayRef.current = candidateInnerDisplay;
  } else if (hasFailed) {
    stableInnerDisplayRef.current = null;
  }

  const innerDisplay = hasFailed
    ? null
    : candidateInnerDisplay ?? stableInnerDisplayRef.current;
  // Text now renders directly from this message; no global animation handoff
  // can hide another thread's historical execution status.
  const hasVisibleAssistantText = latestGenerateStep !== undefined && answerTextVisible;

  if (steps.length === 0) return null;

  const latestSubAgentTitle = getLatestSubAgentTraceTitle(displaySteps);
  const summary =
    approvalTraceState === "waiting_approval"
      ? t("chat.thread.agent.waitingApprovalTitle")
      : latestSubAgentTitle ||
        (approvalTraceState === "running"
          ? t("chat.thread.agent.running")
          : summarizeRagProgress(displaySteps));
  const runningCount = displaySteps.filter(
    (step) => step.phase === "start" && !isSubAgentTraceStep(step),
  ).length;
  const completedCount = displaySteps.filter((step) => step.phase === "done").length;
  const workingStateRunning = Boolean(
    workingState && !isTerminalWorkingState(workingState),
  );
  const showActiveSpinner =
    approvalTraceState === "running" || runningCount > 0 || workingStateRunning;

  return (
    <div data-uchat-execution-trace="true" className="mt-chat-trace-top">
      {displaySteps.length > 0 ? (
        <div className="border-b border-border/60 pb-chat-trace-bottom transition-[border-color] duration-200">
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            className="flex w-full items-center gap-2 text-left transition-colors duration-150 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
          >
            <div className="min-w-0 flex flex-1 items-center gap-2 overflow-hidden text-chat-trace">
              <p className="min-w-0 truncate text-text-secondary">{summary}</p>
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {approvalTraceState === null ? (
                <span className="hidden text-[11px] text-text-tertiary sm:inline">
                  {t("chat.executionTrace.stepCount", {
                    completed: completedCount,
                    total: displaySteps.length,
                  })}
                </span>
              ) : null}
              {showActiveSpinner ? (
                <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin text-text-tertiary" />
              ) : null}
              {expanded ? (
                <ChevronDown className="h-4 w-4 shrink-0 text-text-tertiary" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-text-tertiary" />
              )}
            </div>
          </button>

          <div
            aria-hidden={!expanded}
            className={`grid overflow-hidden transition-[grid-template-rows,opacity] duration-300 ease-out ${
              expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
            }`}
          >
            <div className="min-h-0">
              <div className="mt-1 border-t border-border/50 pt-1.5">
                {displaySteps.map((step, index) => {
                  const display = getDisplayExecutionStep(step);
                  const subAgentTrace = isSubAgentTraceStep(step);
                  const effectivePhase =
                    subAgentTrace && step.phase !== "error" ? "done" : step.phase;
                  const clickable =
                    effectivePhase !== "start" &&
                    ((!!step.details && Object.keys(step.details).length > 0) ||
                      (!!step.environment &&
                        Object.keys(step.environment).length > 0));
                  const StatusIcon =
                    effectivePhase === "error"
                      ? AlertCircle
                      : effectivePhase === "start"
                        ? LoaderCircle
                        : CheckCircle2;

                  return (
                    <button
                      type="button"
                      key={step.attemptKey ?? step.nodeId}
                      disabled={!clickable || !messageId}
                      onClick={() => {
                        if (!clickable || !messageId) return;
                        onOpenDetail({
                          messageId,
                          nodeId: step.nodeId,
                          nodeType: step.nodeType,
                          label: display.label,
                          status: effectivePhase,
                          summary: display.summary,
                          details: step.details,
                          environment: step.environment,
                        });
                      }}
                      className={`flex w-full items-start gap-2.5 px-1 py-1.5 text-left transition-colors duration-150 ${
                        clickable
                          ? "cursor-pointer hover:bg-[rgba(var(--color-primary),0.03)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                          : "cursor-default"
                      }`}
                    >
                      <div
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium ${
                          effectivePhase === "error"
                            ? "bg-rose-500/10 text-rose-600"
                            : effectivePhase === "start"
                              ? "bg-amber-500/10 text-amber-600"
                              : "bg-[rgba(var(--color-primary),0.10)] text-primary"
                        }`}
                      >
                        {effectivePhase === "start" ? (
                          <LoaderCircle className="h-3 w-3 animate-spin" />
                        ) : (
                          <span>{index + 1}</span>
                        )}
                      </div>
                      <div className="min-w-0 flex flex-1 items-center gap-2 overflow-hidden">
                        <p className="shrink-0 text-[13px] font-medium text-text-primary">
                          {display.label}
                        </p>
                        {!subAgentTrace && display.summary ? (
                          <>
                            <span className="shrink-0 text-text-tertiary">·</span>
                            <p className="min-w-0 truncate text-[12px] leading-5 text-text-secondary">
                              {display.summary}
                            </p>
                          </>
                        ) : null}
                      </div>
                      <div className="ml-auto flex shrink-0 items-center gap-2 pt-0.5">
                        <StatusIcon
                          className={`h-3.5 w-3.5 ${
                            effectivePhase === "start"
                              ? "animate-spin text-text-tertiary"
                              : effectivePhase === "error"
                                ? "text-danger-text"
                                : "text-text-tertiary"
                          }`}
                        />
                        {clickable ? (
                          <ChevronRight className="h-3.5 w-3.5 text-text-tertiary" />
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {innerDisplay ? (
        <div
          data-testid="agent-inner-status-region"
          aria-hidden={hasVisibleAssistantText}
          className={`grid overflow-hidden transition-[grid-template-rows,opacity,margin] duration-300 ease-out ${
            hasVisibleAssistantText
              ? "mt-0 grid-rows-[0fr] opacity-0"
              : "mt-2 grid-rows-[1fr] opacity-100"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            {innerDisplay.kind === "subagent" ? (
              <SubAgentWorkingStateView state={innerDisplay.state} />
            ) : (
              <div
                data-testid="agent-inner-status"
                className="flex items-start gap-2 px-1 text-[13px] leading-5 text-text-secondary"
              >
                <span
                  className="mt-[7px] h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary/70"
                  aria-hidden="true"
                />
                <p className="min-w-0 break-words">{innerDisplay.text}</p>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
