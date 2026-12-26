import { useState } from "react";
import type { ScheduleTarget } from "@/shared/platform/desktopRuntime";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { Modal } from "@/shared/ui/Modal";
import { change, type Action, type Plan } from "./api";
import { useScheduleLabels } from "./labels";
import type { ProposalTarget } from "./proposal-events";
import ScheduleProposal from "./ScheduleProposal";
import { ScheduleDialog } from "./ScheduleDialog";
import { ScheduleList } from "./ScheduleList";
import ScheduleResults from "./ScheduleResults";
import { useScheduleAction } from "./useScheduleAction";

type View =
  | { kind: "list"; notice?: string; focusId?: string }
  | { kind: "proposal"; target: ProposalTarget }
  | { kind: "edit"; plan?: Plan }
  | { kind: "results"; target?: ScheduleTarget; plan?: Plan }
  | { kind: "confirm"; plan: Plan; action: "skip" | "run-now" | "end"; requestId: string };

export default function ScheduleManager({
  target,
  recent,
  proposal,
  onClose,
}: {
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
  const [revision, setRevision] = useState(0);
  const l = useScheduleLabels();
  const { busy, problem, submit, setProblem } = useScheduleAction();
  function list(notice?: string) {
    setProblem(undefined);
    setRevision((v) => v + 1);
    setView({ kind: "list", notice });
  }
  function perform(plan: Plan, action: Action, requestId: string) {
    void submit(
      (signal) => change(plan, action, requestId, signal),
      () => list(action === "run-now" ? l.started : l.updated),
    );
  }
  if (view.kind === "proposal")
    return (
      <ScheduleProposal
        target={view.target}
        onClose={onClose}
        manage={(focusId) => setView({ kind: "list", focusId })}
      />
    );
  if (view.kind === "edit")
    return (
      <ScheduleDialog
        editing={view.plan}
        onClose={() => list()}
        onSaved={() => list(view.plan ? l.saved : l.added)}
      />
    );
  if (view.kind === "results")
    return <ScheduleResults target={view.target} plan={view.plan} onClose={onClose} onBack={() => list()} />;
  if (view.kind === "confirm") {
    const { action, plan, requestId } = view;
    const description =
      action === "end"
        ? l.endNote
        : action === "skip"
          ? l.skipNote
          : plan.nextAt === null
            ? l.confirmLate
            : l.runNote;
    return (
      <Modal open width={430} title={l[action]} closable={!busy} footer={null} onClose={() => list()}>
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
      </Modal>
    );
  }
  return (
    <ScheduleList
      key={revision}
      onReload={() => setProblem(undefined)}
      onClose={onClose}
      busy={busy}
      notice={view.notice}
      focusId={view.focusId}
      error={problem?.message}
      edit={(plan) => setView({ kind: "edit", plan })}
      results={(plan, item) =>
        setView({ kind: "results", plan, target: item && { planId: item.planId, occurrenceId: item.id } })
      }
      act={(plan, action) => {
        setProblem(undefined);
        if (action === "pause" || action === "resume") return perform(plan, action, "");
        setView({ kind: "confirm", plan, action, requestId: crypto.randomUUID() });
      }}
    />
  );
}
