import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getDesktopRuntime } from "@/shared/platform/desktopRuntime";
import {
  getSpeechSettings, getTtsVoices, previewSpeech, saveSpeechSettings,
  type SpeechSettings, type TtsProviderId, type TtsVoiceSummary,
} from "@/shared/api/tts";
import { Button, Select, TextInput } from "@/shared/ui";
import { message } from "@/shared/ui/Message";
import { Volume2, Square } from "lucide-react";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";
import SpeechRow from "./SpeechRow";
import Slider from "@/shared/ui/Slider";
import Switch from "@/shared/ui/Switch";
import { autoReadEnabled, setAutoRead } from "@/shared/lib/autoRead";
import AudioInputs from "./AudioInputs";
import SettingsPageLayout from "../../components/SettingsPageLayout";

const report = (error: unknown) => message.error(error instanceof Error ? error.message : String(error));

export default function SpeechSettingsPage() {
  const { platform } = getDesktopRuntime();
  const windows = platform === "win32";
  const mac = platform === "darwin";
  const { t } = useTranslation();
  const [settings, setSettings] = useState<SpeechSettings>();
  const [selected, setSelected] = useState<TtsProviderId | "">("");
  const [config, setConfig] = useState<Record<string, unknown>>({});
  const [voices, setVoices] = useState<TtsVoiceSummary[]>([]);
  const [baseUrl, setBaseUrl] = useState("");
  const [modelId, setModelId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [automatic, setAutomatic] = useState(autoReadEnabled);
  const [saving, setSaving] = useState(false);

  const [voiceState, setVoiceState] = useState<"idle" | "loading" | "ready" | "failed">("idle");
  const [retry, setRetry] = useState(0);
  const [preview, setPreview] = useState<"idle" | "loading" | "playing">("idle");
  const [error, setError] = useState("");
  const current = useRef<AbortController | null>(null);
  const system = selected === "windows_builtin" || selected === "macos_builtin";
  const missing = system && voiceState === "ready" && Boolean(config.defaultVoice)
    && !voices.some(voice => voice.id === config.defaultVoice);
  const invalid = !selected || saving || missing || (system && voiceState !== "ready");

  function stop() {
    current.current?.abort();
    current.current = null;
    setPreview("idle");
  }

  useEffect(() => () => current.current?.abort(), []);

  function draft() {
    const api = selected === "api_provider" ? { baseUrl, modelId, apiKey: apiKey || undefined } : undefined;
    return { config, api };
  }

  async function listen() {
    if (current.current) return stop();
    if (!selected || invalid) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setError("");
    setPreview("loading");
    try {
      const result = await previewSpeech(selected, draft(), signal);
      if (signal.aborted) return;
      const bytes = Uint8Array.from(atob(result.audio), c => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.mimeType }));
      const audio = new Audio(url);
      signal.addEventListener("abort", () => {
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        URL.revokeObjectURL(url);
      }, { once: true });
      audio.onended = stop;
      audio.onerror = () => { setError(t("settings.speech.playback")); stop(); };
      await audio.play();
      if (!signal.aborted) setPreview("playing");
    } catch (reason) {
      if (signal.aborted) return;
      setError(reason instanceof Error ? reason.message : String(reason));
      stop();
    }
  }

  function load(data: SpeechSettings) {
    const id = data.selectedProviderId;
    setSettings(data);
    const supported = id === "api_provider" || (windows && (id === "windows_builtin" || id === "piper_local"))
      || (mac && id === "macos_builtin");
    setSelected(supported && id ? id : "");
    setConfig(data.providers.find(p => p.providerId === id)?.config ?? {});
    setBaseUrl(data.api.baseUrl);
    setModelId(data.api.modelId);
    setApiKey("");
  }

  useEffect(() => {
    void getSpeechSettings().then(load).catch(report);
  }, []);

  useEffect(() => {
    if (!system || !selected) return;
    let disposed = false;
    setVoices([]);
    setVoiceState("loading");
    void getTtsVoices(selected).then(result => {
      if (disposed) return;
      setVoices(result.voices);
      setVoiceState(result.voices.length ? "ready" : "failed");
    }).catch(reason => {
      if (disposed) return;
      setVoiceState("failed");
      report(reason);
    });
    return () => { disposed = true; };
  }, [selected, system, retry]);

  async function save() {
    if (!selected || saving) return;
    setSaving(true);
    try {
      setError("");
      load(await saveSpeechSettings(selected, draft()));
      message.success(t("settings.speech.saved"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  const field = (key: string, label: string) => (
    <TextInput label={label} value={String(config[key] ?? "")}
      onChange={value => setConfig({ ...config, [key]: value })} />
  );
  const slider = (key: string, label: string, min: number, max: number, step: number, initial: number) => {
    const value = Number(config[key] ?? initial);
    return (
      <SpeechRow label={label}>
        <div className="flex items-center gap-3">
          <Slider compact ariaLabel={label} min={min} max={max} step={step}
            value={value} onChange={next => setConfig({ ...config, [key]: next })} />
          <output className="w-10 shrink-0 text-right text-xs tabular-nums text-text-secondary">{value}</output>
        </div>
      </SpeechRow>
    );
  };

  return (
    <SettingsPageLayout miniTitle={t("settings.general.page.miniTitle")} title={t("settings.speech.title")}
      contentClassName="space-y-4 pt-6" contentMode="flow">
      <SectionCard title={t("settings.speech.output")} divided action={
        <div className="flex items-center gap-3">
          <Button size="sm" disabled={invalid && preview === "idle"} onClick={() => void listen()}>
            {preview === "idle" ? <Volume2 size={16} aria-hidden /> : <Square size={14} aria-hidden />}
            {preview === "idle" ? t("settings.speech.preview") : preview === "loading"
              ? t("settings.speech.generating") : t("settings.speech.stop")}
          </Button>
          <Button size="sm" variant="primary" disabled={invalid || preview !== "idle"} onClick={() => void save()}>
            {t("settings.speech.save")}
          </Button>
        </div>
      }>
        <fieldset disabled={!settings || saving || preview !== "idle"} className="min-w-0 divide-y divide-border">
          <SpeechRow label={t("settings.speech.engine")}>
            <Select compact ariaLabel={t("settings.speech.engine")} value={selected}
              disabled={!settings || saving || preview !== "idle"}
              options={[
                { value: "", label: t("settings.speech.choose") },
                ...(mac ? [{ value: "macos_builtin", label: t("settings.speech.mac") }] : []),
                ...(windows ? [
                  { value: "windows_builtin", label: t("settings.speech.windows") },
                  { value: "piper_local", label: "Piper" },
                ] : []),
                { value: "api_provider", label: t("settings.speech.api") },
              ]}
              onChange={id => {
                setError("");
                setVoiceState("idle");
                setSelected(id as TtsProviderId);
                setConfig(settings?.providers.find(p => p.providerId === id)?.config ?? {});
              }} />
          </SpeechRow>
          {!selected && settings?.selectedProviderId && <p role="alert" className="px-4 py-3 text-sm text-danger">{t("settings.speech.unavailable")}</p>}
          {selected === "api_provider" && <>
            <div className="space-y-3 p-4">
              <TextInput label={t("settings.speech.url")} value={baseUrl}
                onChange={value => { setBaseUrl(value); setApiKey(""); }} />
              <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
                <TextInput label={t("settings.speech.model")} value={modelId} onChange={setModelId} />
                <TextInput label={t("settings.speech.key")} type="password" value={apiKey}
                  placeholder={settings?.api.hasApiKey && settings.api.baseUrl === baseUrl ? t("settings.speech.savedKey") : ""}
                  onChange={setApiKey} />
                {field("voice", t("settings.speech.voice"))}
                <Select label={t("settings.speech.format")} value={String(config.responseFormat ?? "mp3")}
                  options={["mp3", "wav", "opus", "flac"].map(value => ({ value, label: value.toUpperCase() }))}
                  onChange={responseFormat => setConfig({ ...config, responseFormat })} />
              </div>
            </div>
            {slider("speed", t("settings.speech.speed"), 0.25, 4, 0.05, 1)}
          </>}
          {selected === "piper_local" && <>
            <div className="grid gap-3 p-4 md:grid-cols-2">
              {field("modelPath", t("settings.speech.path"))}
              {field("speaker", t("settings.speech.speaker"))}
            </div>
          </>}
          {system && <>
            {voiceState === "loading" && <p role="status" className="px-4 py-3 text-sm">{t("settings.speech.loading")}</p>}
            {voiceState === "failed" && <div role="alert" className="flex px-4 py-3 items-center gap-3">
              {t("settings.speech.empty")}
              <Button onClick={() => setRetry(value => value + 1)}>{t("settings.speech.retry")}</Button>
            </div>}
            {missing && <p role="alert" className="px-4 py-3 text-sm text-danger">{t("settings.speech.missing")}</p>}
            <SpeechRow label={t("settings.speech.voice")}>
              <Select disabled={voiceState !== "ready" || preview !== "idle"} compact ariaLabel={t("settings.speech.voice")} value={String(config.defaultVoice ?? "")}
                options={[{ value: "", label: t("settings.speech.default") }, ...voices.map(v => ({ value: v.id, label: v.label }))]}
                onChange={defaultVoice => setConfig({ ...config, defaultVoice })} />
            </SpeechRow>
            {slider("rate", t("settings.speech.speed"), -10, 10, 1, 0)}
            {windows && slider("volume", t("settings.speech.volume"), 0, 100, 1, 100)}
          </>}
        </fieldset>
        <SectionCardRow>
          <span className="text-sm font-medium text-text-primary">{t("settings.speech.autoRead")}</span>
          <Switch checked={automatic} ariaLabel={t("settings.speech.autoRead")} onChange={() => {
            setAutoRead(!automatic);
            setAutomatic(!automatic);
          }} />
        </SectionCardRow>
        {selected === "api_provider" && <p className="px-4 py-3 text-xs text-text-secondary">{t("settings.speech.notice")}</p>}
        {error && <p role="alert" className="px-4 py-3 text-sm text-danger">{error}</p>}
      </SectionCard>
      <AudioInputs />
    </SettingsPageLayout>
  );
}
