import { describeEntry, type CatalogEntry } from "../catalog";
import { openExternalUrl } from "@/shared/platform/desktopRuntime";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import type { ManualMcpServer } from "@/shared/api/tools";
import type { CustomMcpMode } from "../manualConfig";
import { parseCustomMcpConfig, formatCustomMcpConfig } from "../manualConfig";

export default function CustomMcpConfigModalContent({
  entry,
  onCancel,
  onSubmit,
}: {
  entry?: CatalogEntry;
  onCancel: () => void;
  onSubmit: (servers: ManualMcpServer[], accepted: boolean) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<CustomMcpMode>(entry ? "cloud" : "local");
  const [localJson, setLocalJson] = useState("");
  const [cloudJson, setCloudJson] = useState(entry?.json ?? "");
  const [accepted, setAccepted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lineNumbersRef = useRef<HTMLDivElement>(null);
  const value = mode === "local" ? localJson : cloudJson;
  const setValue = mode === "local" ? setLocalJson : setCloudJson;
  const lineCount = value.split("\n").length;

  const format = () => {
    const result = formatCustomMcpConfig(value, mode);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setValue(result.value);
    setError(null);
  };

  const confirm = async () => {
    setSaveError(null);
    const result = parseCustomMcpConfig(value, mode);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    if (!accepted || saving) return;
    setSaving(true);
    try {
      await onSubmit(result.servers, accepted);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : t("app.connectors.installFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      <div className="space-y-1">
        {entry && value === entry.json ? (
          <div className="flex items-center gap-3">
            <img src={entry.logo} alt="" className="h-11 w-11 rounded-ui-control bg-white object-contain p-1.5" />
            <div>
              <p className="text-sm text-text-primary">{describeEntry(entry, i18n?.language)}</p>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <button type="button" className="underline underline-offset-2"
                  onClick={() => void openExternalUrl(entry.homepage).catch(error => setSaveError(error.message))}>
                  {t("app.connectors.catalog." + entry.provider)} · {entry.publisher}
                </button>
                <span>{t("app.connectors.catalog." + entry.pricing)}</span>
                <span>{t("app.connectors.catalog." + entry.auth)}</span>
              </div>
            </div>
          </div>
        ) : <p className="text-sm leading-6 text-text-secondary">{t(entry ? "app.connectors.catalog.edited" : "app.connectors.custom.description")}</p>}
        <p className="text-xs leading-5 text-text-tertiary">{t("app.connectors.custom.saveHint")}</p>
      </div>
      {!entry && <div className="flex items-center gap-1 rounded-ui-control bg-surface-secondary p-1">
        {(["local", "cloud"] as const).map((value) => (
          <Button
            key={value}
            size="xs"
            variant={mode === value ? "secondary" : "ghost"}
            aria-pressed={mode === value}
            onClick={() => { setMode(value); setError(null); setAccepted(false); }}
          >
            {t(`app.connectors.custom.modes.${value}`)}
          </Button>
        ))}
      </div>}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="custom-mcp-json" className="text-xs font-medium text-text-secondary">
            {t("app.connectors.custom.jsonLabel")}
          </label>
          <Button size="xs" variant="ghost" onClick={format}>{t("app.connectors.custom.format")}</Button>
        </div>
        <div className={`relative h-[300px] overflow-hidden rounded-ui-control border bg-surface-secondary focus-within:ring-2 focus-within:ring-primary/20 ${error ? "border-danger" : "border-border"}`}>
          <div className="absolute inset-0 flex font-mono text-[13px] leading-[22px]">
            <div ref={lineNumbersRef} aria-hidden="true" className="stable-scrollbar w-10 shrink-0 overflow-hidden border-r border-border/70 px-2 text-right text-text-tertiary">
              {Array.from({ length: lineCount }, (_, index) => <div key={index}>{index + 1}</div>)}
            </div>
            <textarea
              id="custom-mcp-json"
              ref={textareaRef}
              aria-label={t("app.connectors.custom.jsonLabel")}
              spellCheck={false}
              value={value}
              onChange={(event) => { setValue(event.target.value); setError(null); setAccepted(false); }}
              onScroll={(event) => { if (lineNumbersRef.current) lineNumbersRef.current.scrollTop = event.currentTarget.scrollTop; }}
              className="stable-scrollbar h-full min-w-0 flex-1 resize-none overflow-auto bg-transparent px-3 py-2.5 font-mono text-[13px] leading-[22px] text-text-primary outline-none"
            />
          </div>
        </div>
        {error ? <p role="alert" className="text-xs text-danger">{t(`app.connectors.custom.errors.${error}`)}</p> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
        {saveError && <p role="alert" className="text-xs text-danger">{saveError}</p>}
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={accepted} onChange={e => setAccepted(e.currentTarget.checked)} />
          {t("app.connectors.custom.securityHint")}
        </label>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="secondary" onClick={onCancel}>{t("app.connectors.custom.cancel")}</Button>
          <Button size="sm" disabled={!accepted || saving} onClick={confirm}>{t("app.connectors.custom.confirm")}</Button>
        </div>
      </div>
    </fieldset>
  );
}
