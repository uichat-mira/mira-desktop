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

export function FeishuRobot({ instances, robot, hasSecret, onClose, onSaved }: {
  instances: IntegrationInstanceRecord[];
  robot?: IntegrationCapabilityRecord;
  hasSecret?: boolean;
  onClose: () => void;
  onSaved: (capabilityId: string, connect: boolean) => void;
}) {
  const { t } = useTranslation();
  const originalDomain = robot?.config.domain === "lark" ? "lark" : "feishu";
  const [domain, setDomain] = useState<string>(originalDomain);
  const [name, setName] = useState(robot?.name ?? "");
  const [id, setId] = useState(String(robot?.config.appId ?? ""));
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(robot?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const [parent, setParent] = useState(robot?.instanceId ?? instances.find(i => i.enabled)?.id ?? "");
  const appId = id.trim();
  const appSecret = secret.trim();
  const valid = /^cli_[0-9a-fA-F]{16}$/.test(appId);
  const duplicate = instances.some(i => i.capabilities?.some(c => c.type === "lark.bot" &&
    c.id !== robot?.id && String(c.config.appId ?? "").trim() === appId && appId));
  const keep = hasSecret && robot?.config.appId === appId && originalDomain === domain;
  const invalidSecret = appSecret.length > 256 || /\s/.test(appSecret);
  const disabled = saving || !valid || duplicate || invalidSecret || (!keep && !appSecret);
  const canStart = enabled && !instances.some(i => i.id === parent && !i.enabled);

  async function save(connect: boolean) {
    if (disabled) return;
    setSaving(true);
    setError(false);
    try {
      let instanceId = parent;
      if (!instanceId) {
        const { instance } = await createIntegrationInstance({ provider: "lark", name: t("channelsPage.feishu") });
        instanceId = instance.id;
        setParent(instanceId);
      }
      const payload = {
        name: name.trim() || appId, enabled,
        config: { appId, domain, ...(appSecret && { appSecret }) },
      };
      const { capability } = robot
        ? await updateIntegrationCapability(robot.id, payload)
        : await createIntegrationCapability({ instanceId, provider: "lark", type: "lark.bot", ...payload });
      onSaved(capability.id, connect);
    } catch {
      setError(true);
      setSaving(false);
    }
  }

  return <Modal open width={480} onClose={onClose} closable={!saving}
    title={t(robot ? "channelsPage.editFeishu" : "channelsPage.addFeishu")}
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
        <a href={domain === "lark" ? "https://open.larksuite.com/app" : "https://open.feishu.cn/app"}
          target="_blank" rel="noopener noreferrer" className="mr-2 text-primary hover:underline">
          {t(domain === "lark" ? "channelsPage.larkConsole" : "channelsPage.fsConsole")} ↗
        </a>
        {t("channelsPage.copyCredentials")}
      </p>
      {!robot && instances.filter(i => i.enabled).length > 1 &&
        <Select label={t("channelsPage.instance")} value={parent} onChange={setParent}
          options={instances.filter(i => i.enabled).map(i => ({ value: i.id, label: i.name }))} />}
      <div className="grid grid-cols-2 gap-3">
        <TextInput label={t("channelsPage.name")} ariaLabel={t("channelsPage.name")} value={name}
          onChange={setName} placeholder={t("channelsPage.optional")} />
        <Select label={t("channelsPage.platform")} value={domain} onChange={value => { setDomain(value); setSecret(""); }}
          options={[{ value: "feishu", label: t("channelsPage.feishu") }, { value: "lark", label: "Lark" }]} />
      </div>
      <TextInput label="App ID" ariaLabel="App ID" value={id} autoComplete="off" placeholder="cli_…"
        onChange={value => { if (robot && value.trim() !== appId) setSecret(""); setId(value); }}
        error={duplicate ? t("channelsPage.duplicateApp") : appId && !valid ? t("channelsPage.invalidApp") : undefined} />
      <TextInput label="App Secret" ariaLabel="App Secret" value={secret} onChange={setSecret}
        type="password" autoComplete="new-password" error={invalidSecret ? t("channelsPage.invalidSecret") : undefined}
        placeholder={keep ? t("channelsPage.keep") : t("channelsPage.enterSecret")} />
      {robot && <div className="flex items-center justify-between text-sm">
        <span>{t("channelsPage.enabled")}</span>
        <Switch checked={enabled} ariaLabel={t("channelsPage.enabled")} onChange={() => setEnabled(!enabled)} />
      </div>}
      <p className="select-text text-xs leading-5 text-text-secondary">{t("channelsPage.fsEvents")}</p>
      {error && <p role="alert" className="text-sm text-danger-text">{t("channelsPage.saveFailed")}</p>}
    </div>
  </Modal>;
}
