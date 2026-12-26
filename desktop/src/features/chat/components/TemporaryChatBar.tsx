import { MessageSquareDashed } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChatRuntime } from "@/shared/uchat/core";
import { exitTemporaryChat } from "../core/temporary";
export function TemporaryChatBar({ runtime }: { runtime: ChatRuntime }) {
  const { t } = useTranslation();
  return (
    <div className="mr-2 flex items-center gap-2 text-xs text-text-secondary">
      <MessageSquareDashed aria-hidden className="h-4 w-4 shrink-0" />
      <span className="hidden md:inline">{t("chat.sidebar.temporaryHint")}</span>
      <button
        className="shrink-0 rounded-lg px-3 py-1 text-primary hover:bg-primary/10"
        type="button"
        onClick={() => void exitTemporaryChat(runtime)}
      >
        {t("chat.sidebar.temporaryExit")}
      </button>
    </div>
  );
}
