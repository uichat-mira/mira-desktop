import { trimTrailingSlash } from "@ui-chat-mira/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import Switch from "@/shared/ui/Switch";
import { setImageGenerationEnabled, getImageGenerationConfig, saveImageGenerationConfig } from "@/shared/api/tools";
import { TextInput } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import Card from "@/shared/ui/Card";

export default function ImageConfigPanel({ onSaved }: { onSaved: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const [baseUrl, setUrl] = useState("");
  const [modelId, setModel] = useState("");
  const [apiKey, setKey] = useState("");
  const [savedEndpoint, setSavedEndpoint] = useState("");
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const reuseKey = Boolean(savedEndpoint) && savedEndpoint === trimTrailingSlash(baseUrl.trim());
  useEffect(() => {
    let active = true;
    getImageGenerationConfig().then(config => {
      if (!active || !config) return;
      setEnabled(config.enabled);
      setUrl(config.baseUrl);
      setModel(config.modelId);
      if (config.hasApiKey) setSavedEndpoint(trimTrailingSlash(config.baseUrl));
    }).catch(e => { if (active) setError(String(e)); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);
  const toggle = async () => {
    if (busy || enabled === null) return;
    setBusy(true);
    setError("");
    try {
      const saved = await setImageGenerationEnabled(!enabled);
      setEnabled(saved.enabled);
      await onSaved();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const url = new URL(baseUrl.trim());
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        throw Error("Invalid OpenAI Images URL");
      const saved = await saveImageGenerationConfig({ baseUrl, modelId, apiKey: apiKey.trim() || undefined });
      setEnabled(saved.enabled);
      setUrl(saved.baseUrl);
      setModel(saved.modelId);
      setKey("");
      setSavedEndpoint(saved.baseUrl);
      await onSaved();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  };
  return <Card className="space-y-4">
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm font-medium">OpenAI Images</span>
      <Switch ariaLabel={t("settings.development.capabilities.groups.image.label")}
        checked={enabled === true} disabled={busy || enabled === null} onChange={() => void toggle()} />
    </div>
    <p className="text-xs text-text-secondary">{t("settings.development.capabilities.groups.image.description")}</p>
    <TextInput label="Base URL" value={baseUrl} disabled={busy} onChange={value => { setUrl(value); setKey(""); }} />
    <TextInput label="Model ID" value={modelId} disabled={busy} onChange={setModel} />
    <TextInput label="API Key" type="password" placeholder={reuseKey ? t("settings.development.capabilities.groups.image.savedKey") : ""} value={apiKey} disabled={busy} onChange={setKey} />
    {error && <div role="alert" className="text-sm text-danger">{error}</div>}
    <Button disabled={busy || !baseUrl.trim() || !modelId.trim() || (!reuseKey && !apiKey.trim())} onClick={() => void save()}>{t("settings.development.capabilities.config.save")}</Button>
  </Card>;
}
