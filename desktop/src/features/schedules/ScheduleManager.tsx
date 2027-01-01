import { useState, type ReactNode } from "react";
import type { ScheduleTarget } from "@/shared/platform/desktopRuntime";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { change, type Action, type Plan, type Purpose } from "./api";
import { useScheduleLabels } from "./labels";
import type { ProposalTarget } from "./proposal-events";
import ScheduleProposal from "./ScheduleProposal";
import { ScheduleEditor } from "./ScheduleEditor";
import { ScheduleFrame, ScheduleList } from "./ScheduleList";
import ScheduleResults from "./ScheduleResults";
import { SchedulePanel } from "./SchedulePanel";
import { useScheduleAction } from "./useScheduleAction";

type View =
  | { kind: "list"; notice?: string; focusId?: string }
  | { kind: "proposal"; target: ProposalTarget }
  | { kind: "edit"; plan?: Plan; purpose?: Purpose; date?: number }
  | { kind: "results"; target?: ScheduleTarget; plan?: Plan }
  | { kind: "confirm"; plan: Plan; action: "skip" | "run-now" | "end"; requestId: string };

export default function ScheduleManager({
  accountKey,
  target,
  recent,
  proposal,
  onClose,
}: {
  accountKey?: string;
  target?: ScheduleTarget;
  recent?: boolean;
  proposal?: ProposalTarget;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(() =>
    proposal
      ? { kind: "proposal", target: proposal }
      : target || recent
        ? { kind: "results", target }
        : { kind: "list" },
  );
  // Direct links only load their target. Once opened, the workspace keeps its
  // selection and active range while a full-page editor or result is visible.
  const [hasList, setHasList] = useState(view.kind === "list");
  const [selectedId, setSelectedId] = useState(target?.planId);
  const [revision, setRevision] = useState(0);
  const l = useScheduleLabels();
  const { busy, problem, submit, setProblem } = useScheduleAction();

  function list(notice?: string, focusId?: string) {
    setProblem(undefined);
    if (focusId) setSelectedId(focusId);
    setHasList(true);
    setRevision((v) => v + 1);
    setView({ kind: "list", notice, focusId });
  }
  function perform(plan: Plan, action: Action, requestId: string) {
    void submit(
      (signal) => change(plan, action, requestId, signal),
      () => list(action === "run-now" ? l.started : l.updated),
    );
  }

  let panel: ReactNode;
  if (view.kind === "proposal") {
    panel = <ScheduleProposal target={view.target} onClose={onClose} manage={(id) => list(undefined, id)} />;
  } else if (view.kind === "edit") {
    panel = (
      <ScheduleEditor
        editing={view.plan}
        initialPurpose={view.purpose}
        initialDate={view.date}
        onClose={() => list()}
        onSaved={(plan) => list(view.plan ? l.saved : l.added, plan.id)}
      />
    );
  } else if (view.kind === "results") {
    panel = (
      <ScheduleResults
        key={view.target ? view.target.planId + "/" + view.target.occurrenceId : (view.plan?.id ?? "recent")}
        target={view.target}
        plan={view.plan}
        onClose={onClose}
        onBack={() => list()}
      />
    );
  } else if (view.kind === "confirm") {
    const { action, plan, requestId } = view;
    const description =
      action === "end"
        ? l.endNote
        : action === "skip"
          ? l.skipNote
          : plan.nextAt === null
            ? l.confirmLate
            : l.runNote;
    panel = (
      <SchedulePanel title={l[action]}>
        <div className="max-w-xl">
          <ConfirmDialog
            title={plan.definition.title}
            description={description}
            tone={action === "end" ? "danger" : "default"}
            loading={busy}
            errorMessage={problem?.message}
            cancelText={l.cancel}
            loadingText={l.saving}
            confirmText={problem?.conflict ? l.retry : l[action]}
            onCancel={() => list()}
            onConfirm={() => (problem?.conflict ? list() : perform(plan, action, requestId))}
          />
        </div>
      </SchedulePanel>
    );
  }

  if (!hasList) return <ScheduleFrame>{panel}</ScheduleFrame>;

  return (
    <ScheduleList
      revision={revision}
      accountKey={accountKey}
      selectedId={
        view.kind === "edit"
          ? view.plan?.id
          : view.kind === "results"
            ? (view.plan?.id ?? view.target?.planId)
            : selectedId
      }
      panel={panel}
      lockSelection={view.kind === "edit" || view.kind === "confirm" || view.kind === "proposal"}
      onSelect={(id) => {
        setProblem(undefined);
        setSelectedId(id);
        setView({ kind: "list" });
      }}
      onReload={() => setProblem(undefined)}
      busy={busy}
      notice={view.kind === "list" ? view.notice : undefined}
      focusId={view.kind === "list" ? view.focusId : undefined}
      error={view.kind === "list" ? problem?.message : undefined}
      edit={(plan, purpose, date) => {
        if (plan) setSelectedId(plan.id);
        setView({ kind: "edit", plan, purpose, date });
      }}
      results={(plan, item) => {
        if (plan) setSelectedId(plan.id);
        setView({ kind: "results", plan, target: item && { planId: item.planId, occurrenceId: item.id } });
      }}
      act={(plan, action) => {
        setSelectedId(plan.id);
        setProblem(undefined);
        if (action === "pause" || action === "resume") return perform(plan, action, "");
        setView({ kind: "confirm", plan, action, requestId: crypto.randomUUID() });
      }}
    />
  );
}
