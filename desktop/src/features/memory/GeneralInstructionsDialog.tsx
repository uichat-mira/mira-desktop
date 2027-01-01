import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getGeneralInstructions,
  saveGeneralInstructions,
  type GeneralInstructions,
} from "@/shared/api/generalInstructions";
import { Button, TextArea } from "@/shared/ui";
import { ModalShell } from "@/shared/ui/Modal";

const limit = 500;

export default function GeneralInstructionsDialog({ onClose }: { onClose: () => void }) {
  const { i18n } = useTranslation();
  const say = (cn: string, en: string) => i18n.language.startsWith("en") ? en : cn;
  const [saved, setSaved] = useState<GeneralInstructions>();
  const [draft, setDraft] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"read" | "save" | "conflict">();

  useEffect(() => {
    let active = true;
    getGeneralInstructions().then(
      value => {
        if (!active) return;
        setSaved(value);
        setDraft(value.text);
      },
      () => { if (active) setError("read"); },
    );
    return () => { active = false; };
  }, [attempt]);

  const text = draft.trim();
  const clearing = !!saved?.text && !text;
  const canSave = saved && text !== saved.text && text.length <= limit && !saving && error !== "conflict";

  async function save() {
    if (!saved || !canSave) return;
    setSaving(true);
    try {
      await saveGeneralInstructions(saved.revision, text);
      onClose();
    } catch (e) {
      setError(e instanceof Error && "code" in e && e.code === "GENERAL_INSTRUCTIONS_CONFLICT" ? "conflict" : "save");
      setSaving(false);
    }
  }

  return (
    <ModalShell
      open
      title={say("通用指令", "General instructions")}
      width={520}
      closable={!saving}
      maskClosable={false}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          {saved?.text && text && error !== "conflict" && (
            <Button variant="ghost" size="sm" className="mr-auto" disabled={saving} onClick={() => setDraft("")}>
              {say("清空", "Clear")}
            </Button>
          )}
          <Button size="sm" disabled={saving} onClick={onClose}>{say("取消", "Cancel")}</Button>
          {error === "read" || error === "conflict" ? (
            <Button size="sm" onClick={() => {
              setSaved(undefined);
              setError(undefined);
              setAttempt(value => value + 1);
            }}>
              {error === "read" ? say("重试", "Retry") : say("放弃草稿并重载", "Discard draft and reload")}
            </Button>
          ) : (
            <Button size="sm" variant={clearing ? "danger" : "primary"} disabled={!canSave} onClick={() => void save()}>
              {saving ? say("保存中…", "Saving…") : clearing ? say("确认清空", "Confirm clear") : say("保存", "Save")}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="leading-6 text-text-secondary">
          {say("本机普通对话会将指令发给主模型，关闭记忆后仍生效。",
            "Applies to regular chats on this computer, with or without a persona. Sent to the main model even when memory is off.")}
        </p>
        {saved ? (
          <div className="space-y-1.5">
            <TextArea
              label={say("希望 Mira 遵循的要求", "How should Mira respond?")}
              placeholder={say("例如，先给结论，再说明依据。遇到不确定的事，请直接告诉我。",
                "Give the conclusion first, then the reasons. Tell me when you’re unsure.")}
              rows={6}
              value={draft}
              disabled={saving}
              onChange={value => { setDraft(value); if (error === "save") setError(undefined); }}
              error={text.length > limit ? say("请缩短到 500 字以内", "Use up to 500 characters") : undefined}
            />
            <div className="flex items-start justify-between gap-3 text-xs leading-5 text-text-secondary">
              <span>{clearing
                ? say("清空会阻止仍在使用旧指令的任务继续执行。", "Clearing stops tasks that still use these instructions.")
                : say("本次要求和人格的「和我相处」设置优先。", "Your current request and persona-specific preferences take priority.")}</span>
              <span className="shrink-0 tabular-nums">{text.length} / {limit}</span>
            </div>
          </div>
        ) : !error && <p role="status">{say("读取中…", "Loading…")}</p>}
        {error && <p role="alert" className="text-danger-text">
          {error === "read" ? say("无法读取通用指令。", "Could not load instructions.")
            : error === "conflict" ? say("指令已在别处修改。请先复制需要保留的草稿。", "Instructions changed elsewhere. Copy any draft you want to keep.")
            : say("保存失败，草稿仍在。请重试。", "Could not save. Your draft is still here. Try again.")}
        </p>}
      </div>
    </ModalShell>
  );
}
