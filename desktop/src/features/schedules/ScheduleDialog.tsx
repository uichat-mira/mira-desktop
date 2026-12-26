import { useId, useState } from "react";
import { Button } from "@/shared/ui/Button";
import { TextArea, TextInput } from "@/shared/ui/Input";
import { Modal } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { preview, save, type Definition, type Plan, type Preview, type Purpose } from "./api";
import type { ProposalTarget } from "./proposal-events";
import { useScheduleAction } from "./useScheduleAction";
import { useScheduleLabels } from "./labels";
import { makeTiming, toTiming } from "./timing";
import { ScheduleTiming } from "./ScheduleTiming";
import { ScheduleReview } from "./ScheduleReview";
import { ScheduleSource } from "./ScheduleSource";

type Props = {
  onClose: () => void;
  onSaved: (plan: Plan) => void;
  onReload?: () => void;
  proposal?: ProposalTarget;
  requiresFile?: boolean;
} & (
  | { editing: Plan; draft?: never; requestId?: never }
  | { editing?: never; draft?: Definition; requestId?: string }
);

const purposes: Purpose[] = ["reminder", "report", "morning", "monitor"];

// Both the management entry and a conversation proposal start in edit
// mode. Only an explicit second action can submit the exact server preview.
export function ScheduleDialog({
  editing,
  draft,
  requestId,
  onClose,
  onSaved,
  proposal,
  requiresFile,
  onReload,
}: Props) {
  const initial = editing?.definition ?? draft;
  const [key] = useState(() => requestId ?? crypto.randomUUID());
  const [purpose, setPurpose] = useState<Purpose>(initial?.purpose ?? "reminder");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");
  const [workspace, setWorkspace] = useState(initial?.workspace);
  const [model, setModel] = useState(initial?.model);
  const [timing, setTiming] = useState(() => makeTiming(initial));
  const [notify, setNotify] = useState(initial?.notification !== "silent");
  const [review, setReview] = useState<Preview>();
  const { busy, problem, setProblem, submit } = useScheduleAction();
  const l = useScheduleLabels();
  const form = useId();
  const reminder = purpose === "reminder";

  const fileRequired = purpose === "monitor" || (!reminder && !!requiresFile);
  function check() {
    if (!title.trim() || !instructions.trim()) return setProblem({ message: l.missing });
    if (title.trim().length > 160 || instructions.trim().length > 16000)
      return setProblem({ message: l.tooLong });
    if (fileRequired && !workspace) return setProblem({ message: l.needsFile });
    let definition: Definition;
    try {
      definition = {
        purpose,
        title: title.trim(),
        instructions: instructions.trim(),
        ...toTiming(timing),
        notification: notify ? "local" : "silent",
        ...(!reminder && { workspace, model }),
      };
    } catch (error) {
      setProblem({ message: error instanceof Error ? error.message : l.badTiming });
      return;
    }
    void submit(
      (signal) => preview(definition, signal, editing?.id, proposal),
      (value) => {
        if (!value.upcoming.length) return setProblem({ message: l.noTime });
        if (definition.workspace && !value.sourceKey) return setProblem({ message: l.sourceError });
        setReview(value);
      },
      true,
    );
  }
  const back = () => {
    setProblem(undefined);
    setReview(undefined);
  };
  const savePlan = () => {
    if (!review) return;
    if (review.upcoming[0] <= Date.now()) {
      setProblem({ message: l.notLatest });
      setReview(undefined);
      return;
    }
    void submit((signal) => save(review, key, editing, signal, proposal), onSaved);
  };
  return (
    <Modal
      open
      width={588}
      maskClosable={false}
      closable={!busy || !review}
      onClose={onClose}
      title={review ? l.review : editing ? l.editTitle : l.add}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {problem && (
            <p role="alert" className="mr-auto min-w-0 flex-1 basis-48 text-xs text-danger-text">
              {problem.message}
            </p>
          )}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy && !!review}
            autoFocus={!!review}
            key={review ? "back" : "cancel"}
            onClick={review ? back : onClose}
          >
            {review ? l.back : l.cancel}
          </Button>
          {problem?.conflict ? (
            <Button size="sm" onClick={onReload ?? onClose}>
              {l.retry}
            </Button>
          ) : review ? (
            <Button key="save" size="sm" variant="primary" disabled={busy} onClick={savePlan}>
              {busy ? l.saving : editing ? l.update : l.confirm}
            </Button>
          ) : (
            <Button key="preview" size="sm" variant="primary" disabled={busy} type="submit" form={form}>
              {busy ? l.saving : l.reviewButton}
            </Button>
          )}
        </div>
      }
    >
      {review ? (
        <ScheduleReview value={review} paused={editing?.state === "paused"} />
      ) : (
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            check();
          }}
        >
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            {proposal && <p className="text-xs text-text-secondary">{l.proposalHint}</p>}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <Select
                compact
                label={l.subject}
                value={purpose}
                onChange={(p) => setPurpose(p as Purpose)}
                options={purposes.map((value) => ({ value, label: l[value] }))}
              />
              <TextInput
                compact
                autoFocus
                label={l.name}
                value={title}
                onChange={setTitle}
                placeholder={reminder ? l.reminderExample : l.example}
              />
            </div>
            <TextArea
              compact
              rows={2}
              label={reminder ? l.body : l.instructions}
              value={instructions}
              onChange={setInstructions}
              placeholder={reminder ? l.reminderExample : l.actionHint}
            />
            {!reminder && (
              <div className="space-y-1">
                <ScheduleSource value={workspace} onChange={setWorkspace} required={fileRequired} />
                {editing && workspace && <p className="text-xs text-text-tertiary">{l.renew}</p>}
                {model && (
                  <p className="text-xs text-text-secondary">
                    {model}{" "}
                    <Button variant="link" size="xs" onClick={() => setModel(undefined)}>
                      {l.reselect}
                    </Button>
                  </p>
                )}
              </div>
            )}
            <div className="border-y border-border py-3">
              <ScheduleTiming value={timing} onChange={setTiming} />
              {purpose === "monitor" && timing.frequency === "once" && (
                <p role="status" className="mt-2 text-xs text-warning-text">
                  {l.onceMonitor}
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium">{l.notify}</p>
                <p className="text-xs text-text-secondary">{notify ? l.private : l.silent}</p>
              </div>
              <Switch checked={notify} onChange={() => setNotify(!notify)} ariaLabel={l.notify} size="sm" />
            </div>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
