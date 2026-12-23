import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";
import { TextInput } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import Switch from "@/shared/ui/Switch";
import {
  createIntegrationCapability, createIntegrationInstance, updateIntegrationCapability,
  sendWecomRobotCapabilityTestMessage, type IntegrationCapabilityRecord,
} from "@/shared/api/integrations";

export type WebhookTarget = { instanceId?: string; hook?: IntegrationCapabilityRecord };

export function WecomWebhook({ target, onClose }: { target: WebhookTarget; onClose: () => void }) {
  const { t } = useTranslation();
  const { hook } = target;
  const [instanceId, setInstanceId] = useState(target.instanceId);
  const original = String(hook?.config.webhookUrl ?? "");
  const [url, setUrl] = useState(original);
  const [secret, setSecret] = useState("");
  const [enabled, setEnabled] = useState(hook?.enabled ?? true);
  const [content, setContent] = useState("");
  const [format, setFormat] = useState("markdown");
  const [mentionAll, setMentionAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const dirty = !hook || url.trim() !== original || !!secret.trim() || enabled !== hook.enabled;

  async function save() {
    setBusy(true);
    try {
      const config = { ...hook?.config, webhookUrl: url.trim(),
        ...(secret.trim() && { webhookSecret: secret.trim() }) };
      if (hook) {
        await updateIntegrationCapability(hook.id, { enabled, config });
      } else {
        let id = instanceId;
        if (!id) {
          const created = await createIntegrationInstance({ provider: "wecom", name: t("channelsPage.wecom") });
          id = created.instance.id;
          setInstanceId(id);
        }
        await createIntegrationCapability({ instanceId: id, provider: "wecom", type: "wecom.webhook_robot",
          name: t("channelsPage.webhook"), enabled, config });
      }
      onClose();
    } catch {
      setFeedback(t("channelsPage.saveFailed"));
      setBusy(false);
    }
  }

  async function send() {
    if (!hook || dirty || busy || !enabled || !content.trim()) return;
    setBusy(true);
    setFeedback("");
    try {
      const result = await sendWecomRobotCapabilityTestMessage(hook.id, {
        content: content.trim(), format: format === "text" ? "text" : "markdown", mentionAll: format === "text" && mentionAll,
      });
      setFeedback(t(result.success ? "channelsPage.sent" : "channelsPage.actionFailed"));
    } catch {
      setFeedback(t("channelsPage.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return <Modal open width={460} onClose={onClose} closable={!busy} title={t("channelsPage.webhook")}
    footer={<Button disabled={busy || !dirty || !url.trim()} onClick={save}>{t("channelsPage.save")}</Button>}>
    <fieldset disabled={busy} className="space-y-4">
      <TextInput label="Webhook URL" ariaLabel="Webhook URL" type="password" autoComplete="off" value={url} onChange={setUrl} />
      <TextInput label="Secret" ariaLabel="Secret" type="password" autoComplete="new-password" value={secret}
        placeholder={t(hook?.config.webhookSecret ? "channelsPage.keep" : "channelsPage.optional")} onChange={setSecret} />
      <div className="flex items-center justify-between">
        <span>{t("channelsPage.enableHook")}</span>
        <Switch checked={enabled} ariaLabel={t("channelsPage.enableHook")} onChange={() => setEnabled(!enabled)} />
      </div>
      {hook && enabled && !dirty && original && <>
        <TextInput label={t("channelsPage.testContent")} ariaLabel={t("channelsPage.testContent")} value={content} onChange={setContent} />
        <Select value={format} onChange={value => { setFormat(value); setMentionAll(false); }} options={[
          { value: "markdown", label: "Markdown" }, { value: "text", label: t("channelsPage.textFormat") },
        ]} />
        <div className="flex items-center gap-2">
          {format === "text" && <>
            <span>{t("channelsPage.mentionAll")}</span>
            <Switch checked={mentionAll} ariaLabel={t("channelsPage.mentionAll")} onChange={() => setMentionAll(!mentionAll)} />
          </>}
          <Button className="ml-auto" variant="outline" disabled={busy || !content.trim()} onClick={send}>
            {t("channelsPage.sendTest")}
          </Button>
        </div>
      </>}
      {feedback && <p role="status">{feedback}</p>}
    </fieldset>
  </Modal>;
}
