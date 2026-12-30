import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Eraser, MessageSquareReply, RotateCcw, SlidersHorizontal, Square } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextArea } from "@/shared/ui/Input";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { useRolePreview } from "../hooks/useRolePreview";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleDraft } from "../types";
import type { TrialDraft } from "@/shared/api/rolePreview";
import { PreviewModelButton } from "./PreviewPicker";
import RolePreviewTranscript from "./RolePreviewTranscript";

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

export default function RolePreviewChat({
  roleName, roleAvatarSrc, roleId, revisionId, revisionLabel, prompt, lastQuestion, rememberQuestion,
}: RolePreviewChatProps) {
  const t = useRoleTranslation();
  const [mode, setMode] = useState<Mode>("single");
  const [question, setQuestion] = useState("");
  const [aligned, setAligned] = useState(false);
  const [include, setInclude] = useState(false);
  const [binding, choose] = useState<TrialDraft["binding"]>();
  const { model, turns, attempt, busy, blocked, ask, clear, stop, reload } = useRolePreview(binding);
  const continuous = mode === "continuous";
  const last = turns.at(-1);
  const retry = !!lastQuestion && lastQuestion === question.trim() && (!continuous || !!attempt?.error);

  const feed = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = feed.current;
    const controls = toolbar.current;
    if (!list || !controls) return;
    const latest = list.lastElementChild?.lastElementChild as HTMLElement | null;
    // Short panes scroll the controls with the conversation. On a taller
    // pane leave room for the pinned controls above the latest question.
    const pinnedHeight = () => getComputedStyle(controls).position === "sticky" ? controls.offsetHeight : 0;
    let inset = pinnedHeight();
    list.scrollTop = (last || attempt) && latest && attempt?.error !== "unavailable" ? latest.offsetTop - inset : 0;
    const observer = new ResizeObserver(() => {
      if (!list.clientHeight) return;
      const next = pinnedHeight();
      if (next !== inset && list.scrollTop > 0) list.scrollTop += inset - next;
      inset = next;
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [attempt, last]);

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

  const modelLabel = model ? [model.modelId, model.effort !== "off" && model.effort].filter(Boolean).join(" · ")
    : t(model === null ? "compare.model" : "preview.loading");
  const profileAction = t(aligned ? "preview.resetProfile" : "preview.alignProfile");
  const hasMessages = !!(last || attempt);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={feed} className="relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [container-type:size]">
        <div ref={toolbar} className="top-0 z-10 shrink-0 space-y-1 border-b border-border bg-surface-secondary pb-1 [@container(min-height:280px)]:sticky">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <SegmentedTabs<Mode> className="max-w-full" value={mode} size="sm" onChange={next => { if (next !== mode) reset(next); }}
              items={[
                { value: "single", label: t("preview.single") },
                { value: "continuous", label: t("preview.continuous") },
              ]} />
            <IconButton size="xs" ariaLabel={t("preview.clear")} title={t("preview.clear")}
              onClick={() => { reset(mode); rememberQuestion(""); }}>
              <Eraser className="size-4" />
            </IconButton>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <PreviewModelButton label={modelLabel} binding={binding} disabled={busy} onChange={next => {
              clear();
              setInclude(false);
              setAligned(false);
              rememberQuestion("");
              choose(next);
            }} />
            {roleId && <Button size="xs" className="min-w-0 max-w-[48%]" variant={aligned ? "secondary" : "ghost"} aria-pressed={aligned}
              title={profileAction} aria-label={profileAction}
              disabled={busy || (continuous && hasMessages)}
              onClick={() => { clear(); setAligned(!aligned); }}>
              <SlidersHorizontal className="size-3.5 shrink-0" /><span className="truncate">{t("studio.profile")}</span>
            </Button>}
          </div>
          {model === null && (
            <div className="flex flex-wrap items-center gap-1 text-xs text-text-secondary">
              <span role="alert" className="min-w-24 flex-1">{t(binding ? "compare.unavailable" : "preview.unavailable")}</span>
              <Button variant="secondary" size="sm" onClick={reload}>{t("preview.reload")}</Button>
            </div>
          )}
          {hasMessages && <p className="text-xs leading-4 text-text-secondary">{t("preview.resetHint")}</p>}
        </div>

        {hasMessages ? (
          <RolePreviewTranscript turns={turns} attempt={attempt} roleName={roleName} roleAvatarSrc={roleAvatarSrc}
            revisionLabel={revisionLabel} customModel={!!binding} />
        ) : (
          <div className="flex grow flex-col px-2 py-2 text-center text-xs leading-5 text-text-secondary">
            <div className="my-auto space-y-1">
              <p>{t(continuous ? "preview.continuousHint" : "preview.hint")}</p>
              <p>{binding ? t(aligned ? "studio.profile" : "compare.defaults") : t(aligned ? "preview.profileSource" : "preview.outputSource")}</p>
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-1.5 border-t border-border pt-2">
        {roleId && (
          <label className="flex items-center gap-2 text-xs leading-4 text-text-secondary">
            <input type="checkbox" checked={include}
              onChange={event => {
                clear();
                setInclude(event.target.checked);
                if (continuous) setQuestion("");
              }} />
            {t("preview.include")}
          </label>
        )}
        <div className="[&_label]:sr-only [&_textarea]:max-h-[18vh] [&_textarea]:min-h-12">
          <TextArea label={t("preview.question")} compact rows={2} value={question}
            placeholder={t("preview.placeholder")} disabled={busy || blocked} onChange={setQuestion} />
        </div>
        <div className="flex items-center gap-1">
          <p className="min-w-0 flex-1 text-xs leading-4 text-text-secondary">{t("preview.fees")}</p>
          {lastQuestion && !retry && !busy && !blocked && !question && (
            <IconButton size="xs" ariaLabel={t("preview.reuse")} title={t("preview.reuse")} onClick={() => setQuestion(lastQuestion)}>
              <MessageSquareReply className="size-4" />
            </IconButton>
          )}
          {busy ? (
            <Button size="sm" disabled={attempt?.stopping} onClick={stop}>
              <Square className="size-3" />{t(attempt?.stopping ? "preview.stopping" : "preview.stop")}
            </Button>
          ) : (
            <>
              {continuous && last && !blocked && !question && (
                <IconButton size="xs" ariaLabel={t("preview.regenerate")} title={t("preview.regenerate")}
                  disabled={!model} onClick={() => send(true)}>
                  <RotateCcw className="size-4" />
                </IconButton>
              )}
              <Button size="sm" variant="primary" disabled={!model || !question.trim() || !roleName.trim() || blocked} onClick={() => send()}>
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
