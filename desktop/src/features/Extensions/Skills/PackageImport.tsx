import { useTranslation } from "react-i18next";
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { importSkillPackage, type PackageChoice, type SkillDetail } from "@/shared/api/skills";
import { Button } from "@/shared/ui";
import { ModalShell } from "@/shared/ui/Modal";

export function PackageImport({onInstalled}: {onInstalled: (skill: SkillDetail) => void}) {
  const {t} = useTranslation();
  const folder = useRef<HTMLInputElement | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{files: File[]; choices: PackageChoice[]}>();

  function close() {
    setOpen(false);
    setError("");
    setPreview(undefined);
  }

  async function upload(files: File[], choice?: PackageChoice) {
    if (!choice) setPreview(undefined);
    setBusy(true);
    setError("");
    try {
      const result = await importSkillPackage(files, choice);
      if ("choices" in result) setPreview({files, choices: result.choices});
      else {
        close();
        onInstalled(result);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("settings.skills.center.importFailed"));
    } finally {
      setBusy(false);
    }
  }

  function pick(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) void upload(files);
  }

  return <>
    <Button size="xs" variant="secondary" onClick={() => setOpen(true)}><Upload size={14} />{t("settings.skills.center.importSkill")}</Button>
    <ModalShell open={open} onClose={() => { if (!busy) close(); }} title={t("settings.skills.center.importSkill")} width={480} footer={null}>
      <input hidden ref={file} type="file" accept=".md,.zip" onChange={event => pick(event.target)} />
      <input hidden ref={node => { node?.setAttribute("webkitdirectory", ""); folder.current = node; }} type="file" onChange={event => pick(event.target)} />
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => folder.current?.click()}>{t("settings.skills.center.folder")}</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => file.current?.click()}>{t("settings.skills.center.choose")}</Button>
      </div>
      {busy && <p className="mt-3 text-sm">{t("settings.skills.center.processing")}</p>}
      {error && <p role="alert" className="mt-3 text-sm">{error}</p>}
      <div className="max-h-72 overflow-y-auto">
        {preview?.choices.map(choice => (
          <div key={choice.file} className="mt-3 flex items-center gap-3 text-sm">
            <div className="min-w-0 flex-1">
              <div className="truncate">{choice.id}</div>
              <div className="break-all text-xs text-text-tertiary">{choice.file}</div>
            </div>
            <Button size="xs" variant="secondary" disabled={busy || choice.protected || choice.disabled}
              onClick={() => void upload(preview.files, choice)}>
              {choice.protected ? t("settings.skills.center.reserved") : choice.disabled ? t("settings.skills.center.enableFirst") : choice.installed ? t("settings.skills.center.replace") : t("settings.skills.center.install")}
            </Button>
          </div>
        ))}
      </div>
    </ModalShell>
  </>;
}
