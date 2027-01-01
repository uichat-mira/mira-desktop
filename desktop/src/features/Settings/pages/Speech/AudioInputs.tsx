import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopRuntime } from "@/shared/platform/desktopRuntime";
import { loadLocalLanguages, loadInput, saveInput, type SpeechInput } from "@/shared/api/speechInput";
import { RefreshCw } from "lucide-react";
import SectionCard from "@/shared/ui/SectionCard";
import SpeechRow from "./SpeechRow";
import Dictation from "@/shared/ui/Dictation";
import { message } from "@/shared/ui/Message";
import { Button, Select, TextInput } from "@/shared/ui";

type InputState = "checking" | "denied" | "permission" | "noInput" | "inputError" | "ready";

export default function AudioInputs() {
  const { t } = useTranslation();
  const mac = getDesktopRuntime().platform === "darwin";
  const [languages, setLanguages] = useState<string[]>([]);
  const [saved, setSaved] = useState<SpeechInput>();
  const [draft, setDraft] = useState<SpeechInput>();
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    loadInput().then(value => {
      if (disposed) return;
      setSaved(value);
      setDraft(value);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, [attempt]);

  function update(patch: Partial<SpeechInput>) {
    setDraft(current => current && ({ ...current, ...patch }));
    setResult("");
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      const value = await saveInput(draft, secret || undefined);
      setSaved(value);
      setDraft(value);
      setSecret("");
      setResult("");
      message.success(t("settings.speech.saved"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.speech.sttError"));
    } finally {
      setBusy(false);
    }
  }
  const [inputs, setInputs] = useState<MediaDeviceInfo[]>([]);
  const [state, setState] = useState<InputState>("checking");
  const [revision, setRevision] = useState(0);
  const local = draft?.engine === "macos";
  const ready = draft && (local ? languages.includes(draft.localLanguage) : draft.baseUrl.trim() && draft.modelId.trim());
  const canTest = ready && saved === draft && !secret;
  useEffect(() => {
    if (!mac) return;
    let disposed = false;
    loadLocalLanguages().then(response => {
      if (!disposed) setLanguages(response.languages);
    }).catch(() => { if (!disposed) setLanguages([]); });
    return () => { disposed = true; };
  }, [mac, revision]);

  useEffect(() => {
    const devices = navigator.mediaDevices;
    if (!devices?.enumerateDevices) {
      setState("inputError");
      return;
    }
    let version = 0;
    let permission: PermissionStatus | undefined;
    async function refresh() {
      const ticket = ++version;
      if (permission?.state === "denied") {
        setInputs([]);
        setState("denied");
        return;
      }
      try {
        const all = await devices.enumerateDevices();
        if (ticket !== version) return;
        const audio = all.filter(item => item.kind === "audioinput" && item.deviceId !== "communications");
        const namedInputs = audio.filter(item => item.deviceId !== "default");
        setInputs(namedInputs.length ? namedInputs : audio);
        if (permission?.state === "prompt" || (audio.length > 0 && audio.every(item => !item.label))) {
          setState("permission");
        } else {
          setState(audio.length ? "ready" : "noInput");
        }
      } catch {
        if (ticket !== version) return;
        setInputs([]);
        setState("inputError");
      }
    }
    let disposed = false;
    async function observe() {
      // Enumeration never opens a stream or triggers a microphone permission prompt.
      try {
        permission = await navigator.permissions?.query({ name: "microphone" as PermissionName });
      } catch {
        // Some desktop runtimes expose device labels but no microphone permission query.
      }
      if (disposed) return;
      permission?.addEventListener("change", refresh);
      devices.addEventListener("devicechange", refresh);
      void refresh();
    }
    void observe();
    return () => {
      disposed = true;
      version++;
      permission?.removeEventListener("change", refresh);
      devices.removeEventListener("devicechange", refresh);
    };
  }, [revision]);

  const note = t(local ? "settings.speech.localNote" : "settings.speech.sttNote");
  return (
    <SectionCard title={t("settings.speech.input")} divided action={draft &&
      <div className="flex items-center gap-3">
        {canTest && saved && <Dictation test settings={saved} onText={setResult} />}
        <Button size="sm" variant="primary" disabled={busy || !ready || (draft === saved && !secret)}
          onClick={save}>{t("settings.speech.sttSave")}</Button>
      </div>
    }>
      {failed && <Button onClick={() => { setFailed(false); setAttempt(x => x + 1); }}>{t("settings.speech.retry")}</Button>}
      {draft && <>
        <fieldset disabled={busy} className="min-w-0 divide-y divide-border">
          {(mac || local) ? (
            <SpeechRow label={t("settings.speech.inputEngine")} hint={note}>
              <Select compact ariaLabel={t("settings.speech.inputEngine")} value={draft.engine} disabled={busy}
                options={[
                  { value: "macos", label: t("settings.speech.localInput") },
                  { value: "api", label: t("settings.speech.api") },
                ]}
                onChange={value => {
                  setSecret("");
                  const localLanguage = languages.includes(draft.localLanguage) ? draft.localLanguage
                    : languages.find(id => id === navigator.language.replace("-", "_")) ?? languages[0] ?? "";
                  update({ engine: value === "macos" ? "macos" : "api", localLanguage });
                }} />
            </SpeechRow>
          ) : <p className="px-4 py-3 text-xs text-text-secondary">{note}</p>}
          {!local && <div className="space-y-3 p-4">
            <TextInput label={t("settings.speech.url")} value={draft.baseUrl}
              onChange={baseUrl => { setSecret(""); update({ baseUrl }); }} />
            <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
              <TextInput label={t("settings.speech.model")} value={draft.modelId} onChange={modelId => update({ modelId })} />
              <TextInput label={t("settings.speech.key")} type="password" value={secret}
                placeholder={saved?.hasApiKey && saved.baseUrl === draft.baseUrl ? t("settings.speech.savedKey") : ""}
                onChange={value => { setSecret(value); setResult(""); }} />
            </div>
          </div>}
          <SpeechRow label={t("settings.speech.mic")} hint={state !== "ready" &&
            <span role="status">{t(`settings.speech.${state}`)}</span>}>
            <Select compact ariaLabel={t("settings.speech.mic")} value={draft.deviceId} disabled={busy}
              endAction={{
                ariaLabel: t("settings.speech.refresh"),
                icon: <RefreshCw size={14} />,
                onClick: () => setRevision(value => value + 1),
              }}
              onChange={deviceId => update({ deviceId })}
              options={[
                { value: "", label: t("settings.speech.default") },
                ...inputs.filter(device => device.deviceId && device.deviceId !== "default").map((device, index) => ({
                  value: device.deviceId, label: device.label || t("settings.speech.device", { index: index + 1 }),
                })),
                ...(draft.deviceId && !inputs.some(item => item.deviceId === draft.deviceId)
                  ? [{ value: draft.deviceId, label: t("settings.speech.deviceMissing") }] : []),
              ]} />
          </SpeechRow>
          {local ? (
            <SpeechRow label={t("settings.speech.localLanguage")}>
              <Select compact ariaLabel={t("settings.speech.localLanguage")} disabled={busy || !languages.length}
                value={languages.includes(draft.localLanguage) ? draft.localLanguage : ""}
                options={[
                  { value: "", label: t("settings.speech.chooseLanguage") },
                  ...languages.map(value => ({
                    value, label: new Intl.DisplayNames([navigator.language], { type: "language" }).of(value.replaceAll("_", "-")) ?? value,
                  })),
                ]} onChange={localLanguage => update({ localLanguage })} />
            </SpeechRow>
          ) : (
            <SpeechRow label={t("settings.speech.language")}>
              <TextInput compact ariaLabel={t("settings.speech.language")} placeholder="zh / en"
                value={draft.language} onChange={language => update({ language })} />
            </SpeechRow>
          )}
          {local && !languages.length && <p role="status" className="px-4 py-3 text-sm">{t("settings.speech.localUnavailable")}</p>}
        </fieldset>
        {!local && canTest && saved && <p className="px-4 py-3 break-all text-xs text-text-secondary">
          {t("settings.speech.target", { url: saved.baseUrl + "/audio/transcriptions" })}
        </p>}
        {result && <p role="status" className="whitespace-pre-wrap break-words rounded-ui-control bg-surface-secondary p-3 text-sm">{result}</p>}
      </>}
    </SectionCard>
  );
}
