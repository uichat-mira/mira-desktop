import { useId, useState } from "react";
import { Button } from "@/shared/ui/Button";
import { TextArea, TextInput } from "@/shared/ui/Input";
import { SchedulePanel } from "./SchedulePanel";
import { purposes, visual } from "./schedulePresentation";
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
  initialPurpose?: Purpose;
  initialDate?: number;
  onReload?: () => void;
  proposal?: ProposalTarget;
  requiresFile?: boolean;
} & (
  | { editing: Plan; draft?: never; requestId?: never }
  | { editing?: never; draft?: Definition; requestId?: string }
);

// Both the management entry and a conversation proposal start in edit
// mode. Only an explicit second action can submit the exact server preview.
export function ScheduleEditor({
  editing,
  initialPurpose,
  initialDate,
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
  const [purpose, setPurpose] = useState<Purpose>(initial?.purpose ?? initialPurpose ?? "reminder");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [instructions, setInstructions] = useState(initial?.instructions ?? "");
  const [workspace, setWorkspace] = useState(initial?.workspace);
  const [model, setModel] = useState(initial?.model);
  const [timing, setTiming] = useState(() => {
    const value = makeTiming(initial);
    if (initial) return value;
    if (purpose === "morning" || purpose === "monitor") value.frequency = "DAILY";
    if (initialDate !== undefined && initialDate > Date.now()) {
      const date = new Date(initialDate);
      const part = (n: number) => String(n).padStart(2, "0");
      value.start = `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())}T09:00`;
    }
    return value;
  });
  const [notify, setNotify] = useState(initial?.notification !== "silent");
  const [review, setReview] = useState<Preview>();
  const { busy, problem, setProblem, submit } = useScheduleAction();
  const l = useScheduleLabels();
  const form = useId();
  const reminder = purpose === "reminder";

  const fileRequired = purpose === "monitor" || (!reminder && !!requiresFile);
  function check() {
    if (!title.trim() || !instructions.trim()) return setProblem({ message: l.missing });
    if (title.trim().length > 160 || instructions.trim().length > 16000) return setProblem({ message: l.tooLong });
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
    <SchedulePanel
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
        <div className="mx-auto max-w-5xl">
          <ScheduleReview value={review} paused={editing?.state === "paused"} />
        </div>
      ) : (
        <form
          id={form}
          className="mx-auto w-full max-w-5xl"
          onSubmit={(event) => {
            event.preventDefault();
            check();
          }}
        >
          <fieldset disabled={busy} className="grid min-w-0 gap-5 lg:grid-cols-[1.25fr_1fr]">
            <div className="min-w-0 space-y-4">
              {proposal && <p className="text-xs text-text-secondary">{l.proposalHint}</p>}
              <div className="space-y-4">
                <fieldset className="flex flex-wrap gap-1.5">
                  <legend className="mb-2 text-xs font-medium text-text-secondary">{l.subject}</legend>
                  {purposes.map((p) => {
                    const { icon: Icon, ink } = visual[p];
                    return (
                      <Button
                        key={p}
                        type="button"
                        variant="secondary"
                        size="sm"
                        aria-pressed={purpose === p}
                        onClick={() => setPurpose(p)}
                        className={purpose === p ? "border-primary bg-primary/5" : ""}
                      >
                        <Icon className={"size-4 " + ink} />
                        {l[p]}
                      </Button>
                    );
                  })}
                </fieldset>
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
                rows={4}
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
            </div>
            <div className="min-w-0 space-y-4 border-t border-border pt-4 lg:border-l lg:border-t-0 lg:pl-6 lg:pt-0">
              <div className="space-y-3 border-b border-border pb-4">
                <h3 className="text-sm font-medium">{l.timing}</h3>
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
            </div>
          </fieldset>
        </form>
      )}
    </SchedulePanel>
  );
}
