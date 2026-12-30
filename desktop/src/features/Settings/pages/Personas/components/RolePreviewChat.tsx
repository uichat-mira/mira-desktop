import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, RotateCcw, Square } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { TextArea } from "@/shared/ui/Input";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import {
  UChatAssistantAvatar,
  UChatAssistantBubbleShell,
  UChatUserBubbleShell,
} from "@/shared/uchat/ui/UChatMessageBubbleShells";
import { ContextReceiptView } from "@/shared/uchat/ui/ContextReceiptView";
import { useRolePreview } from "../hooks/useRolePreview";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleDraft } from "../types";
import PersonaBudgetSettings from "./PersonaBudgetSettings";
import type { TrialDraft } from "@/shared/api/rolePreview";
import { PreviewPicker, usePreviewCatalog } from "./PreviewPicker";
import RolePreviewCoverage from "./RolePreviewCoverage";

interface RolePreviewChatProps {
  roleName: string;
  roleAvatarSrc: string | null;
  roleId?: string;
  revisionId?: string;
  revisionLabel?: string;
  prompt: RoleDraft;
  lastQuestion: string;
  rememberQuestion: (question: string) => void;
}

type Mode = "single" | "continuous";

function UserQuestion({ text }: { text: string }) {
  return (
    <UChatUserBubbleShell>
      <div className="whitespace-pre-wrap break-words">{text}</div>
    </UChatUserBubbleShell>
  );
}

export default function RolePreviewChat({
  roleName, roleAvatarSrc, roleId, revisionId, revisionLabel, prompt, lastQuestion, rememberQuestion,
}: RolePreviewChatProps) {
  const t = useRoleTranslation();
  const [mode, setMode] = useState<Mode>("single");
  const [question, setQuestion] = useState("");
  const [aligned, setAligned] = useState(false);
  const [include, setInclude] = useState(false);
  const [binding, choose] = useState<TrialDraft["binding"]>();
  const [picking, pick] = useState(false);
  const catalog = usePreviewCatalog(picking);
  const { model, turns, attempt, busy, blocked, ask, clear, stop, reload } = useRolePreview(binding);
  const transcript = useRef<HTMLDivElement>(null);
  const continuous = mode === "continuous";
  const last = turns.at(-1);
  const retry = !!lastQuestion && lastQuestion === question.trim() && (!continuous || !!attempt?.error);

  useLayoutEffect(() => {
    const list = transcript.current;
    if (!list) return;
    // Keep long answers readable from their beginning. Only this panel scrolls.
    const latest = list.lastElementChild as HTMLElement | null;
    if (latest) list.scrollTop = latest.offsetTop;
  }, [turns, attempt]);

  async function send(regenerate = false) {
    const text = regenerate ? last?.question : question.trim();
    if (!text || busy || !model || blocked) return;
    rememberQuestion(text);
    const done = await ask({
      name: roleName, prompt,
      ...(aligned && roleId ? { profileRoleId: roleId } : {}),
      ...(include && roleId ? { preferencesRoleId: roleId } : {}),
      ...(continuous && revisionId ? { revisionId } : {}),
    }, text, continuous, regenerate);
    if (done && continuous && !regenerate) setQuestion("");
  }

  function reset(next: Mode) {
    clear();
    setMode(next);
    setQuestion("");
    setInclude(false);
    setAligned(false);
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedTabs<Mode> value={mode} size="sm" onChange={next => { if (next !== mode) reset(next); }}
            items={[
              { value: "single", label: t("preview.single") },
              { value: "continuous", label: t("preview.continuous") },
            ]} />
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            {model === undefined ? t("preview.loading") : model === null ? (
              <>
                <span role="alert">{t(binding ? "compare.unavailable" : "preview.unavailable")}</span>
                <Button variant="secondary" size="sm" onClick={reload}>{t("preview.reload")}</Button>
              </>
            ) : <span className="break-all">{model.modelId}{model.effort !== "off" && " · " + model.effort}</span>}
          </div>
        </div>
        {picking ? (
          <PreviewPicker catalog={catalog} binding={binding} disabled={busy} onChange={next => {
            clear();
            setInclude(false);
            setAligned(false);
            rememberQuestion("");
            choose(next);
            if (!next) pick(false);
          }} allowMain />
        ) : (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => pick(true)}>{t("compare.model")}</Button>
        )}
        <p className="text-xs leading-5 text-text-secondary">
          {binding ? (aligned ? t("studio.profile") : t("compare.defaults")) : t(aligned ? "preview.profileSource" : "preview.outputSource")} {t(continuous ? "preview.continuousHint" : "preview.hint")}
        </p>
        {roleId && <Button size="sm" variant="secondary" aria-pressed={aligned}
          disabled={busy || (continuous && !!(last || attempt))}
          onClick={() => { clear(); setAligned(!aligned); }}>
          {t(aligned ? "preview.resetProfile" : "preview.alignProfile")}
        </Button>}
      </div>

      {(last || attempt) && (
        <div ref={transcript} role="log" aria-label={t("preview.chat")}
          className="relative min-h-28 flex-1 space-y-5 overflow-y-auto overscroll-contain pr-1">
          {turns.map(({ question: text, reply, profile }, index) => (
            <section className="space-y-4" key={reply.session?.revision ?? index}>
              <UserQuestion text={text} />
              <div className="flex items-start gap-3">
                <UChatAssistantAvatar src={roleAvatarSrc} name={roleName} />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{roleName}</span>
                    <span className="shrink-0 text-xs text-text-secondary">{t("preview.answer")}</span>
                  </div>
                  <div className="break-words text-xs leading-5 text-text-secondary">
                    {revisionLabel && <span>{revisionLabel} · </span>}
                    {reply.modelId} · {t(profile ? "studio.profile" : binding ? "compare.defaults" : "studio.main")}
                  </div>
                  <UChatAssistantBubbleShell>
                    <div className="whitespace-pre-wrap break-words px-3 py-0.5">{reply.text}</div>
                  </UChatAssistantBubbleShell>
                  <RolePreviewCoverage reply={reply} />
                  {reply.contextReceipt && <ContextReceiptView receipt={reply.contextReceipt} />}
                </div>
              </div>
            </section>
          ))}
          {attempt && (
            <div className="space-y-3">
              {!attempt.retry && <UserQuestion text={attempt.question} />}
              {!attempt.stopping && attempt.error !== "unavailable" && (
                <p role="status" className="text-sm text-text-secondary">
                  {t("preview." + (attempt.error ?? "thinking"))}
                  {attempt.deficit && t("preview.deficit", { count: attempt.deficit })}
                </p>
              )}
              {attempt.error === "budgetExceeded" && <PersonaBudgetSettings />}
            </div>
          )}
        </div>
      )}

      <div className="space-y-3 border-t border-border pt-3">
        <TextArea label={t("preview.question")} compact rows={3} value={question}
          placeholder={t("preview.placeholder")} disabled={busy || blocked} onChange={setQuestion} />
        {roleId && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={include}
              onChange={event => {
                clear();
                setInclude(event.target.checked);
                if (continuous) setQuestion("");
              }} />
            {t("preview.include")}
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => { reset(mode); rememberQuestion(""); }}>
            {t("preview.clear")}
          </Button>
          {lastQuestion && !retry && !busy && !blocked && !question && (
            <Button variant="secondary" size="sm" onClick={() => setQuestion(lastQuestion)}>{t("preview.reuse")}</Button>
          )}
          <div className="flex-1" />
          {busy ? (
            <Button size="sm" disabled={attempt?.stopping} onClick={stop}>
              <Square className="size-3" />{t(attempt?.stopping ? "preview.stopping" : "preview.stop")}
            </Button>
          ) : (
            <>
              {continuous && last && !blocked && !question && (
                <Button variant="secondary" size="sm" disabled={!model} onClick={() => send(true)}>
                  <RotateCcw className="size-4" />{t("preview.regenerate")}
                </Button>
              )}
              <Button size="sm" disabled={!model || !question.trim() || !roleName.trim() || blocked} onClick={() => send()}>
                {retry ? <RotateCcw className="size-4" /> : <ArrowUp className="size-4" />}
                {t(retry ? "preview.retry" : "preview.send")}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
