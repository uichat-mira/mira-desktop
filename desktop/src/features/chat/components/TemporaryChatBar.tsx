import { Link } from "react-router-dom";
import { message } from "@/shared/ui/Message";
import { Brain, MessageCircleDashed, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatRuntime } from "@/shared/uchat/core";
import { exitTemporaryChat, startTemporaryChat } from "../core/temporary";
export function ChatMemoryActions({ runtime }: { runtime: ChatRuntime }) {
  const { t } = useTranslation();
  const label = t("chat.sidebar.temporary");
  return (
    <div className="mr-2 flex items-center gap-1 text-[13px] text-text-secondary">
      <button
        type="button"
        aria-label={label}
        title={label}
        className="inline-flex items-center gap-1.5 rounded-lg p-2 hover:bg-surface-soft"
        onClick={() =>
          void startTemporaryChat(runtime).catch(() =>
            message.error(t("chat.sidebar.temporaryFailed")),
          )
        }
      >
        <MessageCircleDashed size={17} aria-hidden />
        <span className="hidden md:inline">{label}</span>
      </button>
      <span aria-hidden className="mx-1 h-4 w-px bg-border" />
      <Link
        to="/memory"
        className="inline-flex items-center gap-1.5 rounded-full bg-surface-soft px-3 py-1.5 hover:bg-primary/10"
        aria-label={t("app.navigation.memory")}
        title={t("app.navigation.memory")}
      >
        <Brain size={16} aria-hidden />
        <span className="hidden sm:inline">{t("app.navigation.memory")}</span>
      </Link>
    </div>
  );
}

export function TemporaryWelcome() {
  const { t } = useTranslation();
  return (
    <div className="mb-6 flex flex-col items-center gap-2 px-3 text-center">
      <MessageCircleDashed aria-hidden className="mb-1 text-primary" size={34} strokeWidth={1.5} />
      <h2 className="text-xl font-semibold text-text-primary">{t("chat.sidebar.temporary")}</h2>
      <p className="text-sm leading-6 text-text-secondary">{t("chat.sidebar.temporaryHint")}</p>
    </div>
  );
}

export function TemporaryChatBar({ runtime }: { runtime: ChatRuntime }) {
  const { t } = useTranslation();
  return (
    <div className="mr-2 flex items-center gap-2 text-xs text-text-secondary">

      <button
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-text-primary hover:bg-surface-soft"
        type="button"
        onClick={() => void exitTemporaryChat(runtime)}
      >
        <X size={15} aria-hidden />
        {t("chat.sidebar.temporaryExit")}
      </button>
    </div>
  );
}
