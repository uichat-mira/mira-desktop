import { useEffect, useRef, useState } from "react";
import { ArrowUp, RotateCcw, Square } from "lucide-react";
import { getPreviewModel, sendPreview, type TrialModel, type TrialReply } from "@/shared/api/rolePreview";
import { ApiError } from "@/shared/lib/request";
import { Button } from "@/shared/ui/Button";
import { TextArea } from "@/shared/ui/Input";
import {
  UChatAssistantAvatar,
  UChatAssistantBubbleShell,
  UChatUserBubbleShell,
} from "@/shared/uchat/ui/UChatMessageBubbleShells";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleDraft } from "../types";

interface RolePreviewChatProps {
  roleName: string;
  roleAvatarSrc: string | null;
  roleId?: string;
  prompt: RoleDraft;
  lastQuestion: string;
  rememberQuestion: (question: string) => void;
}

type Attempt = {
  question: string;
  reply?: TrialReply;
  error?: "cancelled" | "failed" | "invalid" | "unavailable" | "timeout";
};

function failure(error: unknown): Attempt["error"] {
  if (error instanceof ApiError) {
    switch (error.code) {
      case "ROLE_PREVIEW_UNAVAILABLE": return "unavailable";
      case "ROLE_PREVIEW_TIMEOUT": return "timeout";
      case "NOT_FOUND":
      case "BAD_REQUEST": return "invalid";
    }
  }
  return "failed";
}

export default function RolePreviewChat({
  roleName, roleAvatarSrc, roleId, prompt, lastQuestion, rememberQuestion,
}: RolePreviewChatProps) {
  const t = useRoleTranslation();
  const [model, setModel] = useState<TrialModel | null>();
  const [reload, setReload] = useState(0);
  const [question, setQuestion] = useState("");
  const [include, setInclude] = useState(false);
  const [attempt, setAttempt] = useState<Attempt>();
  const pending = useRef<AbortController | null>(null);
  const busy = !!attempt && !attempt.reply && !attempt.error;

  useEffect(() => {
    const request = new AbortController();
    setModel(undefined);
    getPreviewModel(request.signal).then(value => {
      if (!request.signal.aborted) setModel(value);
    }).catch(() => {
      if (!request.signal.aborted) setModel(null);
    });
    return () => request.abort();
  }, [reload]);

  useEffect(() => () => pending.current?.abort(), []);

  function stop() {
    pending.current?.abort();
    pending.current = null;
    setAttempt(old => old && { question: old.question, error: "cancelled" });
  }

  async function ask() {
    const text = question.trim();
    if (!text || !model || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setAttempt({ question: text });
    rememberQuestion(text);
    try {
      const reply = await sendPreview({
        name: roleName, prompt, question: text,
        ...(include && roleId ? { preferencesRoleId: roleId } : {}),
      }, request.signal);
      if (request.signal.aborted) return;
      setAttempt({ question: text, reply });
      setModel({ modelId: reply.modelId, effort: reply.effort });
    } catch (error) {
      if (request.signal.aborted) return;
      const reason = failure(error);
      if (reason === "unavailable") setModel(null);
      setAttempt({ question: text, error: reason });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  function clear() {
    stop();
    setAttempt(undefined);
    setQuestion("");
    rememberQuestion("");
    setInclude(false);
  }

  const retry = !!lastQuestion && lastQuestion === question.trim();
  const total = attempt?.reply?.usage.totalTokens;

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <div className="flex items-center gap-2 text-sm font-medium">
          {model === undefined ? t("preview.loading") : model === null ? (
            <>
              <span role="alert">{t("preview.unavailable")}</span>
              <Button variant="secondary" size="sm" onClick={() => setReload(n => n + 1)}>{t("preview.reload")}</Button>
            </>
          ) : <span className="break-all">{model.modelId}{model.effort !== "off" && " · " + model.effort}</span>}
        </div>
        <p className="text-xs leading-5 text-text-secondary">{t("preview.hint")}</p>
      </div>

      <div aria-live="polite" className="space-y-5">
        {attempt && (
          <>
            <div className="flex justify-end">
              <UChatUserBubbleShell>
                <div className="whitespace-pre-wrap break-words">{attempt.question}</div>
              </UChatUserBubbleShell>
            </div>
            <div className="flex items-start gap-3">
              <UChatAssistantAvatar src={roleAvatarSrc} name={roleName} />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium">
                  {roleName}
                  {attempt.reply && <span className="text-xs text-text-secondary">{t("preview.answer")}</span>}
                </div>
                {attempt.reply ? (
                  <UChatAssistantBubbleShell>
                    <div className="whitespace-pre-wrap break-words px-3 py-0.5">{attempt.reply.text}</div>
                  </UChatAssistantBubbleShell>
                ) : attempt.error ? (
                  attempt.error !== "unavailable" && <p role="status" className="text-sm">{t("preview." + attempt.error)}</p>
                ) : <p className="text-sm text-text-secondary">{t("preview.thinking")}</p>}
                {!!total && <p className="text-xs text-text-secondary">{t("preview.tokens", { count: total })}</p>}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="space-y-3 border-t border-border pt-4">
        <TextArea label={t("preview.question")} rows={3} value={question}
          placeholder={t("preview.placeholder")} disabled={busy} onChange={setQuestion} />
        {roleId && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={include} disabled={busy}
              onChange={event => setInclude(event.target.checked)} />
            {t("preview.include")}
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={clear}>{t("preview.clear")}</Button>
          {lastQuestion && !retry && !busy && (
            <Button variant="secondary" size="sm" onClick={() => setQuestion(lastQuestion)}>{t("preview.reuse")}</Button>
          )}
          <div className="flex-1" />
          {busy ? (
            <Button size="sm" onClick={stop}><Square className="size-3" />{t("preview.stop")}</Button>
          ) : (
            <Button size="sm" disabled={!model || !question.trim() || !roleName.trim()} onClick={ask}>
              {retry ? <RotateCcw className="size-4" /> : <ArrowUp className="size-4" />}
              {t(retry ? "preview.retry" : "preview.send")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
