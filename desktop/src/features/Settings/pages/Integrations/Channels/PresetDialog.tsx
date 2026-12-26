import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import {
  getChannelSettings, saveChannelSettings,
  type PresetScope, type ChannelSettings, type Selection,
} from "@/shared/api/pi-channel";

export function PresetDialog({ scope, onClose }: { scope: PresetScope; onClose: () => void }) {
  const { t } = useTranslation();
  const [data, setData] = useState<ChannelSettings>();
  const [draft, setDraft] = useState<Selection>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    getChannelSettings(scope).then(result => {
      if (active) {
        setData(result);
        setDraft(result.value);
      }
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [scope]);

  const index = (model: Selection["model"]) => data?.models.findIndex(m =>
    m.providerId === model?.providerId && m.modelId === model?.modelId) ?? -1;
  const modelMissing = !!draft?.model && index(draft.model) < 0;
  const spaceMissing = !!draft?.workspaceId && !data?.workspaces.some(w => w.id === draft.workspaceId);
  const main = data?.models[index(data.main)]?.name;
  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      await saveChannelSettings(scope, draft);
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return <Modal open width={460} onClose={onClose} closable={!saving}
    title={t(scope.bindingId ? "channelsPage.current" : "channelsPage.defaults")}
    footer={<>
      <Button variant="ghost" disabled={!data || saving || data.busy}
        onClick={() => setDraft({agent: "mira", model: null, workspaceId: null})}>
        {t("channelsPage.reset")}
      </Button>
      <Button variant="primary" onClick={save}
        disabled={!draft || data?.busy || saving || modelMissing || spaceMissing}>
        {t("channelsPage.save")}
      </Button>
    </>}>
    <div className="space-y-4">
      <p className="break-all text-xs text-text-secondary">{scope.instanceId} · {t(scope.bindingId ? "channelsPage.currentHint" : "channelsPage.defaultsHint")}</p>
      {draft && data && <>
        <Select label={t("channelsPage.agent")} disabled value={draft.agent} onChange={() => {}}
          options={data.agents.map(a => ({value:a.id, label:a.name}))} />
        <Select label={t("channelsPage.model")} disabled={data.busy || saving}
          value={draft.model ? String(index(draft.model)) : ""}
          options={[
            {value:"", label:[t("channelsPage.follow"), main].filter(Boolean).join(" · ")},
            ...(modelMissing ? [{value:"-1", label:t("channelsPage.invalid")}] : []),
            ...data.models.map((m, i) => ({value:String(i), label:m.name})),
          ]}
          onChange={key => {
            if (key === "-1") return;
            const m = key ? data.models[Number(key)] : null;
            setDraft({...draft, model:m ? {providerId:m.providerId, modelId:m.modelId} : null});
          }} />
        <Select label={t("channelsPage.space")} disabled={data.busy || saving}
          value={draft.workspaceId ?? ""}
          options={[
            {value:"", label:t("channelsPage.privateSpace")},
            ...(spaceMissing ? [{value:draft.workspaceId!, label:t("channelsPage.invalid")}] : []),
            ...data.workspaces.map(w => ({value:w.id, label:w.name})),
          ]}
          onChange={id => setDraft({...draft, workspaceId:id || null})} />
        {data.busy && <p role="status">{t("channelsPage.busy")}</p>}
        {(modelMissing || spaceMissing) && <p className="text-danger-text" role="alert">{t("channelsPage.invalid")}</p>}
      </>}
      {failed && <p role="alert" className="text-danger-text">{t(draft ? "channelsPage.changeFailed" : "channelsPage.loadFailed")}</p>}
    </div>
  </Modal>;
}
