import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/app/providers/AuthProvider";
import { getPersonaBudget, updatePersonaBudget } from "@/shared/api/personaBudget";
import { Gauge } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { message } from "@/shared/ui/Message";
import { ModalShell } from "@/shared/ui/Modal";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

export default function PersonaBudgetSettings({ iconOnly = false }: { iconOnly?: boolean }) {
  const t = useRoleTranslation();
  const { session } = useAuth();
  const [trigger, setTrigger] = useState<HTMLButtonElement>();

  if (!session) return null;
  return (
    <>
      <Button size="sm" aria-haspopup="dialog" aria-label={t("budget.title")} title={t("budget.title")}
        onClick={event => setTrigger(event.currentTarget)}>
        {iconOnly ? <Gauge aria-hidden="true" className="size-4" /> : t("budget.title")}
      </Button>
      {trigger && <BudgetDialog key={session.user.id} onClose={() => {
        setTrigger(undefined);
        trigger.focus();
      }} />}
    </>
  );
}

type Status = "loading" | "loadFailed" | "ready" | "saving" | "saveFailed";

function BudgetDialog({ onClose }: { onClose: () => void }) {
  const t = useRoleTranslation();
  const formId = useId();
  const request = useRef<AbortController>();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>("loading");
  const [saved, setSaved] = useState<number | null>();
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    getPersonaBudget(controller.signal).then(({ maxTokens }) => {
      if (controller.signal.aborted) return;
      if (maxTokens !== null && (!Number.isSafeInteger(maxTokens) || maxTokens <= 0)) {
        throw Error("Invalid persona budget");
      }
      setSaved(maxTokens);
      setCustom(maxTokens !== null);
      setValue(maxTokens?.toString());
      setStatus("ready");
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("loadFailed");
    });
    return () => controller.abort();
  }, [attempt]);

  const saving = status === "saving";
  const limit = Number(value);
  const invalid = custom && (!/^\d+$/.test(value ?? "") || !Number.isSafeInteger(limit) || limit <= 0);
  const maxTokens = custom ? limit : null;
  const canSave = saved !== undefined && !saving && !invalid && maxTokens !== saved;

  async function save() {
    const signal = request.current?.signal;
    if (!canSave || !signal || signal.aborted) return;
    setStatus("saving");
    try {
      const result = await updatePersonaBudget(maxTokens, signal);
      if (signal.aborted) return;
      if (result.maxTokens !== maxTokens) throw Error("Persona budget was not saved");
      message.success(t("budget.saved"));
      onClose();
    } catch {
      if (!signal.aborted) setStatus("saveFailed");
    }
  }

  return (
    <ModalShell open title={t("budget.title")} width={440} onClose={onClose} closable={!saving}
      footer={
        <>
          <Button size="sm" disabled={saving} onClick={onClose}>{t("budget.cancel")}</Button>
          <Button size="sm" variant="primary" type="submit" form={formId} disabled={!canSave}>
            {t(saving ? "budget.saving" : "budget.save")}
          </Button>
        </>
      }>
      {status === "loading" && <p role="status">{t("budget.loading")}</p>}
      {status === "loadFailed" && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
          {t("budget.loadFailed")}
          <Button size="sm" autoFocus onClick={() => setAttempt(n => n + 1)}>{t("budget.retry")}</Button>
        </div>
      )}
      {saved !== undefined && (
        <form id={formId} onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-3">
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <legend className="text-sm leading-6 text-text-secondary">{t("budget.scope")}</legend>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              {(["auto", "custom"] as const).map(mode => {
                const checked = custom === (mode === "custom");
                return (
                  <label key={mode} className="flex cursor-pointer items-center gap-2">
                    <input type="radio" name={formId} value={mode} className="accent-primary"
                      checked={checked} autoFocus={checked}
                      onChange={() => { setCustom(mode === "custom"); setStatus("ready"); }} />
                    {t("budget." + mode)}
                  </label>
                );
              })}
            </div>
            {custom && <TextInput label={t("budget.limit")} value={value ?? ""} disabled={saving}
              error={invalid && value !== undefined ? t("budget.invalid") : undefined}
              onBlur={() => setValue(value ?? "")}
              onChange={next => { setValue(next); setStatus("ready"); }} />}
            <p className="text-xs leading-5 text-text-secondary">{t(custom ? "budget.customHint" : "budget.autoHint")}</p>
          </fieldset>
          {status === "saveFailed" && <p role="alert" className="text-sm text-danger-text">{t("budget.saveFailed")}</p>}
        </form>
      )}
    </ModalShell>
  );
}
