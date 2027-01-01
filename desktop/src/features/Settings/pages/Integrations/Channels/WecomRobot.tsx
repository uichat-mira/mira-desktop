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

export function WecomRobot({ instances, robot, hasSecret, onClose, onSaved }: {
  instances: IntegrationInstanceRecord[];
  robot?: IntegrationCapabilityRecord;
  hasSecret?: boolean;
  onClose: () => void;
  onSaved: (capabilityId: string, connect: boolean) => void;
}) {
  const { t } = useTranslation();
  const [instance, setInstance] = useState(robot?.instanceId ?? instances.find(i => i.enabled)?.id ?? instances[0]?.id ?? "");
  const [name, setName] = useState(robot?.isDefault && !robot.config.botId ? "" : robot?.name ?? "");
  const [bot, setBot] = useState(String(robot?.config.botId ?? ""));
  const [mention, setMention] = useState(String(robot?.config.mentionName ?? ""));
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(robot?.enabled ?? true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const duplicate = instances.some(i => i.capabilities?.some(c => c.type === "wecom.smart_robot" &&
    c.id !== robot?.id && c.config.botId === bot.trim() && bot.trim() !== ""));
  const keepSecret = !!hasSecret && robot?.config.botId === bot.trim();
  const invalidMention = /[@＠]/.test(mention);
  const targetInstance = robot?.instanceId ?? instance;
  const canStart = enabled && !instances.some(i => i.id === targetInstance && !i.enabled);
  const disabled = saving || !bot.trim() || duplicate || invalidMention || (!keepSecret && !secret.trim());

  async function save(connect: boolean) {
    if (disabled) return;
    setSaving(true);
    setError(false);
    try {
      const payload = {
        name: name.trim() || mention.trim() || bot.trim(), enabled,
        config: { botId: bot.trim(), mentionName: mention.trim(), ...(secret.trim() && { secret: secret.trim() }) },
      };
      let capabilityId = robot?.id;
      if (robot) {
        await updateIntegrationCapability(robot.id, payload);
      } else {
        let instanceId = instance;
        if (!instanceId) {
          const created = await createIntegrationInstance({ provider: "wecom", name: t("channelsPage.wecom") });
          instanceId = created.instance.id;
          setInstance(instanceId);
        }
        const created = await createIntegrationCapability({ instanceId, provider: "wecom", type: "wecom.smart_robot", ...payload });
        capabilityId = created.capability.id;
      }
      if (capabilityId) onSaved(capabilityId, connect);
      else { setSaving(false); setError(true); }
    } catch {
      setError(true);
      setSaving(false);
    }
  }

  return <Modal open width={460} onClose={onClose} closable={!saving} title={t(robot?.config.botId ? "channelsPage.edit" : "channelsPage.add")}
    footer={<div className="flex gap-2">
      <Button variant={canStart ? "outline" : "primary"} disabled={disabled}
        onClick={() => void save(false)}>{t("channelsPage.save")}</Button>
      {canStart && <Button disabled={disabled} onClick={() => void save(true)}>{t("channelsPage.saveConnect")}</Button>}
    </div>}>
    <div className="space-y-4">
      <p className="text-xs leading-5 text-text-secondary">{t("channelsPage.credentials")}</p>
      {!robot && instances.length > 1 && <Select label={t("channelsPage.instance")} value={instance} onChange={setInstance}
        options={instances.map(row => ({ value: row.id, label: row.name }))} />}
      <TextInput label={t("channelsPage.name")} value={name} onChange={setName} placeholder={t("channelsPage.optional")} />
      <TextInput label="Bot ID" ariaLabel="Bot ID" value={bot} onChange={setBot} autoComplete="off"
        error={duplicate ? t("channelsPage.duplicateBot") : undefined} />
      <TextInput label="Secret" ariaLabel="Secret" value={secret} onChange={setSecret} type="password" autoComplete="new-password"
        placeholder={keepSecret ? t("channelsPage.keep") : undefined} />
      <TextInput label={t("channelsPage.mention")} value={mention} onChange={setMention} placeholder={t("channelsPage.mentionHint")}
        error={invalidMention ? t("channelsPage.invalidMentionName") : undefined} />
      <div className="flex items-center justify-between">
        <span>{t("channelsPage.enabled")}</span>
        <Switch checked={enabled} ariaLabel={t("channelsPage.enabled")} onChange={() => setEnabled(!enabled)} />
      </div>
      {!!robot?.config.botId && <p className="text-xs text-text-secondary">{t("channelsPage.restartHint")}</p>}
      {error && <p role="alert" className="text-danger-text">{t("channelsPage.saveFailed")}</p>}
    </div>
  </Modal>;
}
