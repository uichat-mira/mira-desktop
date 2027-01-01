import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceFileTarget } from "@ui-chat-mira/core";
import { reviewSkillDraft, type SkillDraftReview } from "@/shared/api/workspaceFiles";
import { Button } from "@/shared/ui/Button";
import { ModalShell } from "@/shared/ui/Modal";
import { message } from "@/shared/ui/Message";

export function SkillDraftButton({target}: {target: WorkspaceFileTarget}) {
  const {t} = useTranslation();
  const [preview,setPreview] = useState<SkillDraftReview>();
  const [busy,setBusy] = useState(false);
  const label = (key: string) => t("app.workbench.files.draft." + key);
  async function review(revision?: string) {
    setBusy(true);
    try {
      const result = await reviewSkillDraft(target,revision);
      if ("saved" in result) {
        setPreview(undefined);
        window.dispatchEvent(new Event("mira:skills-changed"));
        message.success(label("saved"));
      } else setPreview(result);
    } catch (error) {
      setPreview(undefined);
      message.error(error instanceof Error ? error.message : label("failed"));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <Button size="xs" variant="outline" disabled={busy} onClick={() => void review()}>{label("review")}</Button>
    {preview && <ModalShell open title={preview.id} width={680} onClose={() => { if (!busy) setPreview(undefined); }}
      footer={<div className="flex justify-end gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPreview(undefined)}>{label("cancel")}</Button>
        {preview.changes.length > 0 && <Button size="sm" disabled={busy} onClick={() => void review(preview.revision)}>
          {label(preview.updating ? "update" : "save")}
        </Button>}
      </div>}>
      <div className="max-h-[60vh] space-y-3 overflow-y-auto text-sm">
        <p>{label(preview.changes.length ? "check" : "unchanged")}</p>
        {preview.changes.map(change => <section key={change.file}>
          <h3 className="mb-1 font-medium">{change.file}</h3>
          {change.before !== undefined && <pre className="whitespace-pre-wrap break-all text-xs text-text-secondary">{label("before")}{"\n"}{change.before}</pre>}
          <pre className="whitespace-pre-wrap break-all rounded-lg bg-surface-secondary p-3 text-xs">
            {change.diff ? change.diff.split("\n").map((line,i) =>
              <span key={i} className={line.startsWith("+") ? "text-green-700 dark:text-green-400" : line.startsWith("-") ? "text-red-700 dark:text-red-400" : ""}>{line}{"\n"}</span>
            ) : change.text}
          </pre>
        </section>)}
      </div>
    </ModalShell>}
  </>;
}
