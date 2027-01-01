import { useEffect, useState } from "react";
import { getRoleVersion, type RoleHistory } from "@/shared/api/roles";
import type { TrialDraft } from "@/shared/api/rolePreview";
import { TextArea } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import Select from "@/shared/ui/Select";
import { UChatAssistantBubbleShell } from "@/shared/uchat/ui/UChatMessageBubbleShells";
import { useRolePreview } from "../hooks/useRolePreview";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import { versionName } from "../utils";
import { modelLabel, PreviewPicker, usePreviewCatalog } from "./PreviewPicker";
import RolePreviewCoverage from "./RolePreviewCoverage";

type Source = Pick<TrialDraft, "name" | "prompt" | "revisionId">;
type Props = { snapshot: Source; label: string; history?: RoleHistory };
type Catalog = ReturnType<typeof usePreviewCatalog>;

function useSide({ snapshot, history, label }: Props, catalog: Catalog) {
  const [binding, choose] = useState<TrialDraft["binding"]>();
  const [id, select] = useState("");
  const [version, setVersion] = useState<Source | null>();
  const preview = useRolePreview(binding, !!binding);
  const owner = history?.personaId;
  useEffect(() => {
    if (!id || !owner) return;
    let live = true;
    getRoleVersion(owner, id).then(({ content, revisionId }) => {
      if (live) setVersion({ name: content.name, prompt: content.prompt, revisionId });
    }).catch(() => { if (live) setVersion(null); });
    return () => { live = false; };
  }, [id, owner]);

  const options = [{ value: "", label }, ...(history ? history.versions
    .filter(v => v.status === "active" && v.revisionId !== snapshot.revisionId)
    .map(v => ({ value: v.revisionId, label: versionName(history, v.revisionId) })) : [])];
  const source = id ? version : snapshot;
  const model = modelLabel(catalog, binding);
  const title = options.find(item => item.value === id)?.label;
  return {
    preview, id, options, binding, choose, catalog, source,
    change: (next: string) => { setVersion(undefined); select(next); },
    summary: title && model && preview.model && source?.name.trim() ? title + " · " + model : undefined,
  };
}

function Setup({ side, name }: { side: ReturnType<typeof useSide>; name: string }) {
  const t = useRoleTranslation();
  return (
    <fieldset className="grid min-w-0 gap-2 border-t border-border pt-2">
      <legend className="pr-2 text-xs font-semibold">{name}</legend>
      <Select compact ariaLabel={name + t("compare.version")} options={side.options} value={side.id} onChange={side.change} />
      <PreviewPicker catalog={side.catalog} side={name} binding={side.binding} disabled={false} onChange={side.choose} />
      {side.source === null && <p role="alert">{t("preview.invalid")}</p>}
      {side.binding && side.preview.model === null && (
        <div role="alert" className="text-xs text-text-secondary">
          {t("compare.unavailable")}
          <Button size="sm" variant="ghost" onClick={side.preview.reload}>{t("preview.reload")}</Button>
        </div>
      )}
      {side.summary && <p className="break-all text-xs text-text-secondary">{side.summary}</p>}
    </fieldset>
  );
}

function Result({ title, preview }: { title: string; preview: ReturnType<typeof useRolePreview> }) {
  const t = useRoleTranslation();
  const reply = preview.turns[0]?.reply;
  const error = preview.attempt?.error;
  return (
    <section className="space-y-2 border-t border-border pt-3" aria-live="polite">
      <h4 className="break-all text-xs font-semibold">{title}</h4>
      {preview.busy && (
        <div className="flex items-center justify-between text-xs text-text-secondary">
          {t("preview.thinking")}
          <Button size="sm" variant="secondary" onClick={preview.stop}>{t("preview.stop")}</Button>
        </div>
      )}
      {error && <p role="alert">{t(error === "unavailable" ? "compare.unavailable" : "preview." + error)}</p>}
      {reply && <>
        <UChatAssistantBubbleShell>
          <div className="whitespace-pre-wrap break-words px-3 py-1">{reply.text}</div>
        </UChatAssistantBubbleShell>
        <p className="text-xs text-text-secondary">{t("compare.usage", { ...reply.usage })}</p>
        <RolePreviewCoverage reply={reply} />
      </>}
    </section>
  );
}

export default function RoleComparison(props: Props) {
  const t = useRoleTranslation();
  const catalog = usePreviewCatalog(true);
  const a = useSide(props, catalog);
  const b = useSide(props, catalog);
  const [question, setQuestion] = useState("");
  const [sent, setSent] = useState<string[]>();
  const busy = a.preview.busy || b.preview.busy;
  function run() {
    if (sent || busy || !question.trim() || !a.source || !b.source || !a.summary || !b.summary) return;
    setSent([a.summary, b.summary]);
    void a.preview.ask(a.source, question.trim(), false);
    void b.preview.ask(b.source, question.trim(), false);
  }
  return (
    <div className="space-y-4 pb-3 text-sm text-text-primary">
      {sent ? <>
        <p className="whitespace-pre-wrap break-words">{question.trim()}</p>
        <Result title={"A · " + sent[0]} preview={a.preview} />
        <Result title={"B · " + sent[1]} preview={b.preview} />
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => {
          for (const side of [a, b]) {
            side.preview.clear();
            if (!side.preview.model) side.preview.reload();
          }
          setSent(undefined);
        }}>{t("compare.again")}</Button>
      </> : <>
        <Setup side={a} name="A" />
        <Setup side={b} name="B" />
        <TextArea compact rows={3} label={t("preview.question")} value={question} onChange={setQuestion} />
        <p className="text-xs leading-5 text-text-secondary">{t("compare.notice")}</p>
        <Button size="sm" disabled={!question.trim() || !a.summary || !b.summary} onClick={run}>{t("compare.run")}</Button>
      </>}
    </div>
  );
}
