import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import Switch from "@/shared/ui/Switch";
import {
  createIntegrationCapability, updateIntegrationCapability, createIntegrationInstance,
  type IntegrationCapabilityRecord, type IntegrationInstanceRecord,
} from "@/shared/api/integrations";

export const QQ_QUICK_CREATE_URL = "https://q.qq.com/qqbot/openclaw/";
export const QQ_OPEN_PLATFORM_URL = "https://q.qq.com/#/app/bot";

export function QqRobot({ instances, robot, hasSecret, onClose, onSaved }: {
  instances: IntegrationInstanceRecord[];
  robot?: IntegrationCapabilityRecord;
  hasSecret?: boolean;
  onClose: () => void;
  onSaved: (capabilityId: string, connect: boolean) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(robot?.name ?? "");
  const [id, setId] = useState(String(robot?.config.appId ?? ""));
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(robot?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [parent, setParent] = useState(robot?.instanceId ?? instances.find(i => i.enabled)?.id ?? "");
  const appId = id.trim();
  const appSecret = secret.trim();
  const invalidId = !appId || appId.length > 64 || /\s/.test(appId);
  const duplicate = instances.some(i => i.capabilities?.some(c => c.type === "qq.bot" &&
    c.id !== robot?.id && String(c.config.appId ?? "").trim() === appId && !!appId));
  const keep = !!hasSecret && String(robot?.config.appId ?? "").trim() === appId;
  const invalidSecret = appSecret.length > 512 || /\s/.test(appSecret);
  const disabled = saving || invalidId || duplicate || invalidSecret || (!keep && !appSecret);
  const canStart = enabled && !instances.some(i => i.id === parent && !i.enabled);

  async function save(connect: boolean) {
    if (disabled) return;
    setSaving(true);
    setError(false);
    try {
      let instanceId = parent;
      if (!instanceId) {
        const { instance } = await createIntegrationInstance({ provider: "qq", name: t("channelsPage.qq") });
        instanceId = instance.id;
        setParent(instanceId);
      }
      const payload = {
        name: name.trim() || appId, enabled,
        config: { appId, ...(appSecret ? { appSecret } : {}) },
      };
      const { capability } = robot
        ? await updateIntegrationCapability(robot.id, payload)
        : await createIntegrationCapability({ instanceId, provider: "qq", type: "qq.bot", ...payload });
      onSaved(capability.id, connect);
    } catch {
      setError(true);
      setSaving(false);
    }
  }

  const instanceOptions = instances.filter(i => i.enabled);
  return <Modal open width={480} onClose={onClose} closable={!saving}
    title={t(robot ? "channelsPage.editQq" : "channelsPage.addQq")}
    footer={<div className="flex gap-2">
      <Button variant={canStart ? "outline" : "primary"} disabled={disabled} onClick={() => void save(false)}>
        {t("channelsPage.save")}
      </Button>
      {canStart && <Button disabled={disabled} onClick={() => void save(true)}>
        {t("channelsPage.saveConnect")}
      </Button>}
    </div>}>
    <div className="space-y-4">
      <p className="text-xs leading-5 text-text-secondary">
        <a href={QQ_QUICK_CREATE_URL} target="_blank" rel="noopener noreferrer"
          className="mr-2 text-primary hover:underline">{t("channelsPage.qqQuickCreate")} ↗</a>
        <a href={QQ_OPEN_PLATFORM_URL} target="_blank" rel="noopener noreferrer"
          className="mr-2 text-primary hover:underline">{t("channelsPage.qqConsole")} ↗</a>
        {t("channelsPage.qqCredentials")}
      </p>
      {!robot && instanceOptions.length > 1 &&
        <Select label={t("channelsPage.instance")} value={parent} onChange={setParent}
          options={instanceOptions.map(i => ({ value: i.id, label: i.name || t("channelsPage.qq") }))} />}
      <TextInput label={t("channelsPage.name")} ariaLabel={t("channelsPage.name")} value={name}
        onChange={setName} placeholder={t("channelsPage.optional")} />
      <TextInput label="App ID" ariaLabel="App ID" value={id} autoComplete="off" placeholder="App ID"
        onChange={value => { if (robot && value.trim() !== appId) setSecret(""); setId(value); }}
        error={duplicate ? t("channelsPage.duplicateApp") : appId && invalidId ? t("channelsPage.invalidQqApp") : undefined} />
      <TextInput label="App Secret" ariaLabel="App Secret" value={secret} onChange={setSecret}
        type="password" autoComplete="new-password" error={invalidSecret ? t("channelsPage.invalidSecret") : undefined}
        placeholder={keep ? t("channelsPage.keep") : t("channelsPage.enterSecret")} />
      {robot && <div className="flex items-center justify-between text-sm">
        <span>{t("channelsPage.enabled")}</span>
        <Switch checked={enabled} ariaLabel={t("channelsPage.enabled")} onChange={() => setEnabled(!enabled)} />
      </div>}
      <p className="select-text text-xs leading-5 text-text-secondary">{t("channelsPage.qqHint")}</p>
      {error && <p role="alert" className="text-sm text-danger-text">{t("channelsPage.saveFailed")}</p>}
    </div>
  </Modal>;
}
