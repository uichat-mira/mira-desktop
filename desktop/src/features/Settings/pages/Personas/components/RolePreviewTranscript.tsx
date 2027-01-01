import {
  UChatAssistantAvatar,
  UChatAssistantBubbleShell,
  UChatUserBubbleShell,
} from "@/shared/uchat/ui/UChatMessageBubbleShells";
import { ContextReceiptView } from "@/shared/uchat/ui/ContextReceiptView";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { useRolePreview } from "../hooks/useRolePreview";
import PersonaBudgetSettings from "./PersonaBudgetSettings";
import RoleAvatar from "./RoleAvatar";
import RolePreviewCoverage from "./RolePreviewCoverage";

type TranscriptProps = Pick<ReturnType<typeof useRolePreview>, "turns" | "attempt"> & {
  roleName: string;
  roleAvatarSrc: string | null;
  revisionLabel?: string;
  customModel: boolean;
};

function UserQuestion({ text }: { text: string }) {
  return (
    <UChatUserBubbleShell>
      <div className="whitespace-pre-wrap break-words">{text}</div>
    </UChatUserBubbleShell>
  );
}

export default function RolePreviewTranscript({ turns, attempt, roleName, roleAvatarSrc, revisionLabel, customModel }: TranscriptProps) {
  const t = useRoleTranslation();
  return (
    <div role="log" aria-label={t("preview.chat")}
      className="shrink-0 space-y-5 py-2 pr-1 [overflow-wrap:anywhere]">
      {turns.map(({ question: text, reply, profile }, index) => (
        <section className="space-y-3" key={reply.session?.revision ?? index}>
          <UserQuestion text={text} />
          <div className="flex items-start gap-2">
            {roleAvatarSrc ? <UChatAssistantAvatar src={roleAvatarSrc} name={roleName} /> : (
              <RoleAvatar name={roleName} sizeClassName="size-8 shrink-0" />
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className="truncate">{roleName}</span>
                <span className="shrink-0 text-xs text-text-secondary">{t("preview.answer")}</span>
              </div>
              <div className="break-words text-xs leading-5 text-text-secondary">
                {revisionLabel && <span>{revisionLabel} · </span>}
                {reply.modelId} · {t(profile ? "studio.profile" : customModel ? "compare.defaults" : "studio.main")}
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
  );
}
