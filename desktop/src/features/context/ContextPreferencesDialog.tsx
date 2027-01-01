import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ContextSettings } from "@ui-chat-mira/core/context-preferences";
import { useAuth } from "@/app/providers/AuthProvider";
import { getContextSettings, saveContextSettings } from "@/shared/api/contextPreferences";
import { Button } from "@/shared/ui/Button";
import { ModalShell } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";
import { parseDraft, toDraft, type Draft } from "./contextDraft";
import ContextFields from "./ContextFields";

type Props = { threadId?: string; onClose: () => void };
type Status = "loading" | "loadFailed" | "ready" | "saving" | "saveFailed" | "changed";

export default function ContextPreferencesDialog(props: Props) {
  const { session } = useAuth();
  if (!session) return null;
  return <Editor key={JSON.stringify([session.user.id, props.threadId])} {...props} />;
}

function Editor({ threadId, onClose }: Props) {
  const { t } = useTranslation();
  const label = (key: string) => t("settings.contextAllocation." + key);
  const formId = useId();
  const [version, reload] = useState(0);
  const [status, setStatus] = useState<Status>("loading");
  const [current, setCurrent] = useState<ContextSettings>();
  const [draft, setDraft] = useState<Draft>();
  const request = useRef<AbortController>();
  const layer = threadId === undefined ? "account" : "thread";
  const thread = layer === "thread";

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    setStatus("loading");
    setCurrent(undefined);
    setDraft(undefined);
    getContextSettings(threadId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setCurrent(result);
      setDraft(toDraft(result[layer]));
      setStatus("ready");
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("loadFailed");
    });
    const stale = () => {
      controller.abort();
      setStatus("changed");
    };
    window.addEventListener("role-model-config-changed", stale);
    return () => {
      window.removeEventListener("role-model-config-changed", stale);
      controller.abort();
    };
  }, [layer, threadId, version]);

  const saving = status === "saving";
  const parsed = draft && parseDraft(draft, !!current?.model?.contextWindow);
  const changed = !!current && JSON.stringify(toDraft(current[layer])) !== JSON.stringify(draft);
  const canSave = changed && parsed?.errors.size === 0 && (status === "ready" || status === "saveFailed");
  async function save() {
    const signal = request.current?.signal;
    if (!canSave || !current || !parsed || !signal || signal.aborted) return;
    setStatus("saving");
    try {
      const result = await saveContextSettings(threadId, current[layer], parsed.settings, signal);
      if (signal.aborted) return;
      if (JSON.stringify(toDraft(result[layer])) !== JSON.stringify(toDraft(parsed.settings))) throw Error("Save mismatch");
      message.success(label("saved"));
      onClose();
    } catch (error) {
      if (signal.aborted) return;
      const conflict = error && typeof error === "object" && "code" in error && error.code === "CONTEXT_SETTINGS_CHANGED";
      setStatus(conflict ? "changed" : "saveFailed");
    }
  }
  return (
    <ModalShell open title={label(thread ? "threadTitle" : "title")} width={660} onClose={onClose}
      closable={!saving} maskClosable={!saving && !changed}
      footer={<>
        {draft && <Button size="sm" variant="secondary" disabled={saving} onClick={() => setDraft(toDraft({}))}>
          {label(thread ? "clearThread" : "clear")}
        </Button>}
        <Button size="sm" disabled={saving} onClick={onClose}>{label("cancel")}</Button>
        <Button size="sm" variant="primary" type="submit" form={formId} disabled={!canSave}>
          {label(saving ? "saving" : "save")}
        </Button>
      </>}>
      {status === "loading" && <p role="status">{label(status)}</p>}
      {current && draft && parsed && (
        <form id={formId} onSubmit={event => { event.preventDefault(); void save(); }}>
          <ContextFields settings={current} draft={draft} thread={thread} change={setDraft} saving={saving} errors={parsed.errors} />
        </form>
      )}
      {(status === "loadFailed" || status === "saveFailed" || status === "changed") && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 pt-2 text-sm text-danger">
          {label(status)}
          <Button size="sm" onClick={() => reload(n => n + 1)}>{label("retry")}</Button>
        </div>
      )}
    </ModalShell>
  );
}
