import { useId } from "react";
import { useTranslation } from "react-i18next";
import type { MemoryChatCommand, MemoryChatPreference } from "@ui-chat-mira/core";
import { Button } from "@/shared/ui/Button";

type Props = {
  item: MemoryChatPreference;
  busy: boolean;
  onAction(command: MemoryChatCommand, token: string, choice?: "persona" | "shared"): void;
};

// Each row has its own host-issued token. Neither the displayed fragment nor
// the current picker selection is a request parameter.
export function PreferenceReceipt({ item, busy, onAction }: Props) {
  const { t } = useTranslation();
  const description = useId();
  const { content, state, scope, persona, token, addressMode } = item;
  const compact = "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-secondary";
  const mode = addressMode === "inherit"
    ? t("chat.thread.memory.inherit")
    : addressMode === "none" ? t("chat.thread.memory.noNickname") : null;

  if (state === "pending" && token && (scope !== "persona" || persona)) {
    const choose = scope === "choose";
    return (
      <div
        role="group"
        aria-label={content}
        data-preference-state={state}
        data-preference-scope={scope}
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-l-2 border-border pl-3"
      >
        <div className="min-w-[min(100%,12rem)] flex-1">
          <p className="text-sm font-medium">{content}</p>
          <div className="flex flex-wrap gap-x-2 text-xs text-text-secondary">
            {choose ? (
              <>
                <span>
                  {persona
                    ? t("chat.thread.memory.current", { name: persona })
                    : t("chat.thread.memory.who")}
                </span>
                <span>{t("chat.thread.memory.keepOverrides")}</span>
              </>
            ) : (
              <span>
                {scope === "persona"
                  ? t("chat.thread.memory.confirmPersona", { name: persona })
                  : t("chat.thread.memory.confirmShared")}
              </span>
            )}
            {mode && <span>{mode}</span>}
          </div>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-1.5">
          {choose ? (
            <>
              {persona && (
                <Button size="sm" disabled={busy} onClick={() => onAction("select", token, "persona")}>
                  {t("chat.thread.memory.thisPersona")}
                </Button>
              )}
              <Button size="sm" disabled={busy} onClick={() => onAction("select", token, "shared")}>
                {t("chat.thread.memory.allPersonas")}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAction("once", token)}>
                {t("chat.thread.memory.once")}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => onAction("select", token, scope)}>
                {t("chat.thread.memory.savePreference")}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAction("cancel", token)}>
                {t("chat.thread.memory.cancel")}
              </Button>
            </>
          )}
        </div>
      </div>
    );
  }

  const status = () => {
    switch (state) {
      case "done":
        return scope === "shared"
          ? t("chat.thread.memory.remembered")
          : t("chat.thread.memory.personaSaved", { name: persona });
      case "failed":
        return item.retry === "undo"
          ? t("chat.thread.memory.undoFailed")
          : t("chat.thread.memory.saveFailed");
      case "undone":
        return t("chat.thread.memory.undone");
      case "cancelled":
        return t("chat.thread.memory.cancelled");
      default:
        return t("chat.thread.memory.expired");
    }
  };
  const visible = content && state !== "expired" && state !== "pending";
  return (
    <div data-preference-state={state} data-preference-scope={scope} className={compact}>
      <span role={state === "failed" ? "alert" : undefined}>{status()}</span>
      {persona && (state === "failed" || state === "undone") && <span>· {persona}</span>}
      {visible && <span id={description}><span aria-hidden="true">· </span>{content}</span>}
      {mode && (state === "done" || state === "undone") && <span>· {mode}</span>}
      {token && (state === "done" || state === "failed") && (
        <Button
          variant="link"
          disabled={busy}
          aria-describedby={visible ? description : undefined}
          onClick={() => onAction(state === "done" ? "undo" : "retry", token)}
        >
          {state === "done" ? t("chat.thread.memory.undo") : t("chat.thread.memory.retry")}
        </Button>
      )}
    </div>
  );
}
