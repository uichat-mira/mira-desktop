import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, NumberInput, Select, TextInput } from "@/shared/ui";
import {
  getMemoryEmbedding, saveMemoryEmbedding, type MemoryCloudModel, type MemoryEmbedding,
} from "@/shared/api/memory";

function blank(provider: MemoryCloudModel["provider"]): MemoryCloudModel {
  const cf = provider === "cloudflare";
  return {
    provider, model: cf ? "@cf/baai/bge-m3" : "", dimensions: cf ? 1024 : 1536,
    endpoint: "", credential: "", allowCloudTextEgress: false,
  };
}

export default function MemoryEmbeddingSettings() {
  const { t } = useTranslation();
  const label = (key: string) => t("settings.personalization.memory." + key);
  const [current, setCurrent] = useState<MemoryEmbedding | null>();
  const [draft, setDraft] = useState<MemoryCloudModel>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    getMemoryEmbedding().then(
      value => { if (active) setCurrent(value); },
      () => { if (active) setCurrent(null); },
    );
    return () => { active = false; };
  }, []);

  const edit = (change: Partial<MemoryCloudModel>) => {
    if (draft) setDraft({ ...draft, allowCloudTextEgress: false, ...change });
    setFailed(false);
  };
  const save = async (next: MemoryCloudModel | { provider: "builtin" }) => {
    setSaving(true);
    setFailed(false);
    try {
      setCurrent(await saveMemoryEmbedding(next));
      setDraft(undefined);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  if (current === undefined) return null;
  const local = current?.provider === "builtin";
  const summary = !current ? label("unavailable") : local
    ? label("local") + " · " + current.model
    : [current.provider === "cloudflare" ? "Cloudflare" : "OpenAI-compatible", current.endpoint, current.model].join(" · ");
  const cf = draft?.provider === "cloudflare";
  return (
    <div className="border-t border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-text-primary">{label("retrieval")}</div>
          <p className="mt-0.5 break-all text-xs leading-5 text-text-secondary">{summary}</p>
        </div>
        {!local && (
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void save({ provider: "builtin" })}>
            {label("revoke")}
          </Button>
        )}
        {!draft && current && (
          <Button size="sm" variant="ghost" onClick={() => {
            setDraft(current.provider === "builtin" ? blank("cloudflare") : {
              ...blank(current.provider), endpoint: current.endpoint, dimensions: current.dimensions, model: current.model,
            });
            setFailed(false);
          }}>{label(local ? "useCloud" : "changeCloud")}</Button>
        )}
      </div>
      {draft && (
        <fieldset disabled={saving} className="mt-3 min-w-0 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select label={label("service")} value={draft.provider}
              options={[
                { value: "cloudflare", label: "Cloudflare Workers AI" },
                { value: "openai-compatible", label: "OpenAI-compatible" },
              ]}
              onChange={value => { setDraft(blank(value as MemoryCloudModel["provider"])); setFailed(false); }} />
            <TextInput label={label(cf ? "account" : "endpoint")} value={draft.endpoint}
              onChange={endpoint => edit({ endpoint, credential: "" })} placeholder={cf ? label("accountHint") : "https://example.com/v1"} />
            <TextInput label={label("model")} value={draft.model} onChange={model => edit({ model })} />
            <NumberInput label={label("dimensions")} value={draft.dimensions} onChange={dimensions => edit({ dimensions })} />
          </div>
          <TextInput type="password" autoComplete="new-password" label={label("credential")}
            value={draft.credential} onChange={credential => edit({ credential })} />
          <label className="flex items-start gap-2 text-sm leading-5 text-text-secondary">
            <input type="checkbox" className="mt-1" checked={draft.allowCloudTextEgress}
              onChange={event => edit({ allowCloudTextEgress: event.target.checked })} />
            <span className="min-w-0 break-words">
              {t("settings.personalization.memory.disclose", {
                destination: (cf ? "Cloudflare · " : "") + (draft.endpoint.trim() || label("unset")),
                model: draft.model.trim() || label("unset"),
              })}
            </span>
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setDraft(undefined); setFailed(false); }}>
              {label("cancel")}
            </Button>
            <Button size="sm" disabled={saving || !draft.allowCloudTextEgress || !draft.credential.trim()
              || !draft.endpoint.trim() || !draft.model.trim() || !Number.isInteger(draft.dimensions)
              || draft.dimensions < 1 || draft.dimensions > 8192}
              onClick={() => void save(draft)}>{label("saveCloud")}</Button>
          </div>
        </fieldset>
      )}
      {failed && <p className="mt-2 text-xs text-danger-text" role="alert">{label("saveFailed")}</p>}
    </div>
  );
}
