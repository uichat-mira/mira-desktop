import { useTranslation } from "react-i18next";

// useUChatComposerState centralizes app-specific composer gating rules layered
// on top of the protocol-agnostic uchat runtime.
export function useUChatComposerState({
  isCurrentThreadRunning,
  hasDefaultLlm,
}: {
  isCurrentThreadRunning: boolean;
  hasDefaultLlm: boolean;
}) {
  const { t } = useTranslation();
  const disabled = isCurrentThreadRunning || !hasDefaultLlm;
  const placeholder = isCurrentThreadRunning
    ? t("chat.thread.composer.thinking")
    : t(hasDefaultLlm ? "chat.thread.composer.inputPlaceholder" : "chat.thread.composer.configureLlm");
  return { isComposerDisabled: disabled, isSendDisabled: disabled, placeholder };
}
