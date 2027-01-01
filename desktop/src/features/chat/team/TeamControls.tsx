import type { TeamControl, TeamReport } from "@ui-chat-mira/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { TextArea } from "@/shared/ui/Input";
import { ModalShell } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import { controlTeam } from "./backgroundApi";

export function teamActive(phase: TeamReport["phase"]) {
  return phase === "running" || phase === "queued" || phase === "summarizing";
}

// Both surfaces act on the same committed batch and revision. The reply
// draft belongs to this dialog, never to the main conversation's composer.
export function TeamControls({
  report,
  update,
}: {
  report: TeamReport;
  update: (next: TeamReport) => void;
}) {
  const { t } = useTranslation();
  const tr = (key: string) => t("app.workbench.agentTeam." + key);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [choice, choose] = useState<string>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  const questions =
    report.phase === "needs_input" || report.phase === "partial"
      ? report.members.filter(
          (m) => m.state === "needs_input" && m.executor !== "opencode",
        )
      : [];
  const member = questions.find((m) => m.id === choice);
  const text = member ? (drafts[member.id] ?? "") : "";
  const action = teamActive(report.phase)
    ? "stop"
    : report.phase === "stopped"
      ? "resume"
      : report.retryable
        ? "retry"
        : undefined;
  if (!action && !questions.length) return null;
  const revision = report.revision ?? 0;
  async function submit(command: TeamControl) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(false);
    setBusy(true);
    try {
      const next = await controlTeam(report, command, controller.signal);
      if (!controller.signal.aborted) {
        update(next);
        setDrafts({});
        choose(undefined);
      }
    } catch {
      if (!controller.signal.aborted) setError(true);
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const failure = error && (
    <p className="text-xs text-danger" role="alert">
      {tr("controlError")}
    </p>
  );
  return (
    <div className="flex flex-wrap items-center gap-1">
      {action && (
        <Button
          size="xs"
          disabled={busy}
          variant={action === "stop" ? "danger-ghost" : "secondary"}
          data-team-control={action}
          onClick={() => void submit({ action, revision })}
        >
          {tr(action)}
        </Button>
      )}
      {questions.length > 0 && (
        <Button
          size="xs"
          variant="secondary"
          disabled={busy}
          data-team-control="reply"
          onClick={() => {
            setError(false);
            choose(questions[0].id);
          }}
        >
          {tr("supplement")}
        </Button>
      )}
      {!member && failure}
      {member && (
        <ModalShell
          open
          title={tr("supplement")}
          width={460}
          closable={!busy}
          maskClosable={false}
          enableEscapeClose={!busy}
          onClose={() => {
            if (!busy) {
              choose(undefined);
              setError(false);
            }
          }}
          footer={
            <Button
              data-team-confirm="reply"
              variant="primary"
              size="sm"
              disabled={busy || !text.trim() || text.trim().length > 4000}
              onClick={() =>
                void submit({
                  action: "reply",
                  revision,
                  memberId: member.id,
                  text: text.trim(),
                })
              }
            >
              {tr(busy ? "submitting" : "submitReply")}
            </Button>
          }
        >
          <div className="space-y-4">
            {questions.length > 1 ? (
              <Select
                label={tr("members")}
                value={member.id}
                options={questions.map((m) => ({ value: m.id, label: m.goal }))}
                onChange={(id) => {
                  choose(String(id));
                  setError(false);
                }}
                disabled={busy}
              />
            ) : (
              <p className="text-xs text-text-secondary break-words">
                {member.goal}
              </p>
            )}
            <p className="whitespace-pre-wrap break-words text-sm">
              {member.text}
            </p>
            <TextArea
              label={tr("supplementText")}
              value={text}
              onChange={(value) =>
                setDrafts((previous) => ({ ...previous, [member.id]: value }))
              }
              disabled={busy}
              error={text.trim().length > 4000 ? tr("replyLimit") : undefined}
            />
            {failure}
          </div>
        </ModalShell>
      )}
    </div>
  );
}
