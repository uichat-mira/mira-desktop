import { useEffect, useState } from "react";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { post } from "@/shared/lib/request";
import { formatDate, type Definition, type Plan } from "./api";
import { useScheduleLabels } from "./labels";
import { ScheduleDialog } from "./ScheduleDialog";
import type { ProposalTarget } from "./proposal-events";
import { useTranslation } from "react-i18next";

type Response =
  | { state: "pending"; draft: Definition; requiresFile: boolean; expiresAt: number }
  | { state: "created"; plan: Plan }
  | { state: "cancelled" | "expired" | "unavailable" };

type Props = { target: ProposalTarget; onClose: () => void; manage: (planId: string) => void };
export default function ScheduleProposal({ target, onClose, manage }: Props) {
  const [value, setValue] = useState<Response>();
  const [revision, reload] = useState(0);
  const [closing, setClosing] = useState(false);
  const l = useScheduleLabels();
  const { i18n } = useTranslation();
  useEffect(() => {
    const request = new AbortController();
    void post<Response>(
      "/schedules/proposals/" + (closing ? "cancel" : "open"),
      { target },
      { signal: request.signal },
    ).then(
      (result) => {
        if (request.signal.aborted) return;
        if (closing && result.state === "cancelled") onClose();
        else setValue(result);
      },
      () => {
        if (!request.signal.aborted) setValue({ state: "unavailable" });
      },
    );
    return () => request.abort();
  }, [target, revision, closing, onClose]);

  const retry = () => {
    setValue(undefined);
    reload((n) => n + 1);
  };
  if (value?.state === "pending")
    return (
      <ScheduleDialog
        draft={value.draft}
        proposal={target}
        requiresFile={value.requiresFile}
        onReload={retry}
        onClose={() => {
          setValue(undefined);
          setClosing(true);
        }}
        onSaved={(plan) => setValue({ state: "created", plan })}
      />
    );
  const plan = value?.state === "created" ? value.plan : undefined;
  return (
    <Modal
      open
      width={440}
      title={plan ? l.added : l.proposal}
      closable={!closing || !!value}
      onClose={onClose}
      footer={
        plan ? (
          <Button size="sm" variant="primary" onClick={() => manage(plan.id)}>
            {l.manage}
          </Button>
        ) : value?.state === "unavailable" ? (
          <Button size="sm" onClick={retry}>
            {l.retry}
          </Button>
        ) : null
      }
    >
      {plan ? (
        <div role="status" className="space-y-2">
          <h3 className="break-words font-semibold">{plan.definition.title}</h3>
          <p className="text-sm text-text-secondary">
            {plan.nextAt !== null
              ? l.next +
                " · " +
                formatDate(plan.nextAt, i18n.language, plan.definition.rule.zone) +
                " · " +
                plan.definition.rule.zone
              : plan.state === "ended"
                ? l.ended
                : plan.state === "paused"
                  ? l.paused
                  : l.queued}
          </p>
        </div>
      ) : (
        <p role="status" className="text-sm text-text-secondary">
          {!value
            ? l.saving
            : value.state === "cancelled"
              ? l.cancelledProposal
              : value.state === "expired"
                ? l.expiredProposal
                : l.missingProposal}
        </p>
      )}
    </Modal>
  );
}
