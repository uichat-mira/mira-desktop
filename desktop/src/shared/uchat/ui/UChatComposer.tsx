"use client";

import React, { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUp,
  Folder,
  LibraryBig,
  MessageSquareText,
  Paperclip,
  Plus,
  UserRound,
  Square,
  X,
} from "lucide-react";
import type { ChatComposerAction, ChatThreadContextTag } from "../core";
import chatStartLogoLight from "@/assets/branding/chat-start-logo-light.png";
import chatStartLogoDark from "@/assets/branding/chat-start-logo-dark.png";
import { useThemePreferences } from "@/app/providers/ThemeProvider";
import Badge from "@/shared/ui/Badge";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import Tooltip from "@/shared/ui/Tooltip";
import type { UChatThreadViewProps } from "./UChatThreadView";

const imageFileExtensions = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".bmp",
  ".avif",
]);

const isImageFile = (file: File) =>
  file.type.startsWith("image/") ||
  imageFileExtensions.has(
    `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`,
  );

type ComposerProps = Pick<UChatThreadViewProps,
  | "activeThreadId" | "composer" | "capabilities" | "placeholder"
  | "isSendDisabled" | "isComposerDisabled" | "onComposerTextChange"
  | "onComposerAttachmentsChange" | "onComposerAttachmentsAppend" | "onComposerAttachmentRemove"
  | "onSend" | "onCancelSend" | "onComposerAction" | "threadContextTags"
  | "onRemoveThreadContextTag" | "renderComposerEditor" | "composerSuggestion" | "slots"
> & {
  isRunning: boolean;
  showWelcomeEmptyState: boolean;
  onPrepareSubmission: () => void;
};

export function UChatComposer({
  activeThreadId,
  composer,
  capabilities,
  placeholder,
  isSendDisabled,
  isComposerDisabled = isSendDisabled,
  onComposerTextChange,
  onComposerAttachmentsChange,
  onComposerAttachmentsAppend,
  onComposerAttachmentRemove,
  onSend,
  onCancelSend,
  onComposerAction,
  threadContextTags,
  onRemoveThreadContextTag,
  renderComposerEditor,
  composerSuggestion,
  slots,
  isRunning,
  showWelcomeEmptyState,
  onPrepareSubmission,
}: ComposerProps) {
  const { t } = useTranslation();
  const { themeMode } = useThemePreferences();
  const Welcome = slots?.Welcome;
  const chatStartLogo = themeMode === "dark" ? chatStartLogoDark : chatStartLogoLight;
  const composerInput = useRef<HTMLTextAreaElement | null>(null);
  const composerBox = useRef<HTMLDivElement>(null);
  const welcomeTop = useRef<number | undefined>(undefined);
  const prepareSubmission = () => {
    welcomeTop.current = showWelcomeEmptyState ? composerBox.current?.getBoundingClientRect().top : undefined;
    onPrepareSubmission();
  };

  useLayoutEffect(() => {
    if (showWelcomeEmptyState) return;
    const start = welcomeTop.current;
    welcomeTop.current = undefined;
    const box = composerBox.current;
    if (!box || start === undefined || !isRunning || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const offset = start - box.getBoundingClientRect().top;
    if (offset >= 0) return;
    const slide = box.animate?.(
      [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0)" }],
      { duration: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => slide?.cancel();
  }, [activeThreadId, isRunning, showWelcomeEmptyState]);

  return (
    <div
      className={`pointer-events-none absolute inset-x-0 z-20 ${
        showWelcomeEmptyState
          ? "inset-y-0 flex translate-y-[10px] items-center"
          : "bottom-0"
      }`}
    >
      <div
        className={
          showWelcomeEmptyState
            ? "w-full px-4 py-5 sm:px-6 lg:px-8"
            : "bg-gradient-to-t from-surface-secondary via-surface-secondary/95 to-transparent px-4 pb-5 pt-8 sm:px-6 lg:px-8"
        }
      >
        <div className="pointer-events-auto mx-auto w-full max-w-3xl xl:max-w-4xl">
          {showWelcomeEmptyState && Welcome ? <Welcome /> : showWelcomeEmptyState ? (
            <div className="mb-[80px] flex translate-y-[30px] items-center justify-center gap-3 font-serif text-[36px] font-semibold leading-tight tracking-[0.02em] text-ink">
              <img
                src={chatStartLogo}
                alt=""
                aria-hidden="true"
                className="h-11 w-auto shrink-0 object-contain sm:h-12"
                draggable={false}
              />
              <span>{t("chat.thread.welcome.emptyComposerTitle")}</span>
            </div>
          ) : null}
          {composerSuggestion ? (
            <div className="mb-2">{composerSuggestion}</div>
          ) : null}

          <div ref={composerBox} className="overflow-hidden rounded-[20px] border border-cloudy-4/70 bg-pampas-2/90 shadow-[0_8px_22px_rgba(15,23,42,0.035)] backdrop-blur-xl">
            {composer.attachments.length > 0 ? (
              <div className="flex flex-wrap gap-2 border-b border-cloudy-4/55 px-4 pb-3 pt-3">
                {composer.attachments.map((attachment) => (
                  <div
                    key={attachment.id}
                    className="inline-flex items-center gap-2 rounded-full border border-border/70 bg-surface-primary/92 px-3 py-1.5 text-xs text-text-secondary"
                  >
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-surface-secondary text-text-secondary">
                      <Paperclip className="h-3 w-3" />
                    </span>
                    <span className="max-w-44 truncate font-medium text-text-primary">
                      {attachment.file.name}
                    </span>
                    <button
                      type="button"
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full text-text-tertiary transition-colors hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none"
                      aria-label={`Remove ${attachment.file.name}`}
                      onClick={() => {
                        void onComposerAttachmentRemove?.(
                          attachment.id,
                        );
                      }}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            {renderComposerEditor ? (
              renderComposerEditor({
                inputRef: composerInput,
                value: composer.text,
                placeholder,
                disabled: isComposerDisabled,
                onChange: onComposerTextChange,
                onSubmit: () => {
                  if (isSendDisabled) return;
                  prepareSubmission();
                  void onSend();
                },
                onPasteFiles: (files) =>
                  onComposerAttachmentsAppend?.(files),
              })
            ) : (
              <textarea
                ref={composerInput}
                value={composer.text}
                onChange={(event) =>
                  onComposerTextChange(event.target.value)
                }
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    event.ctrlKey &&
                    !isSendDisabled
                  ) {
                    event.preventDefault();
                    prepareSubmission();
                    void onSend();
                  }
                }}
                onPaste={(event) => {
                  const files = Array.from(
                    event.clipboardData?.files ?? [],
                  ).filter(isImageFile);

                  if (files.length > 0) {
                    event.preventDefault();
                    void onComposerAttachmentsAppend?.(files);
                  }
                }}
                placeholder={placeholder}
                className={`h-16 min-h-[40px] w-full resize-none bg-transparent px-4 py-2.5 text-[15px] leading-6 text-text-primary placeholder:text-cloudy-6 focus:outline-none ${
                  isComposerDisabled
                    ? "cursor-not-allowed opacity-60"
                    : ""
                }`}
                rows={3}
                disabled={isComposerDisabled}
              />
            )}

            <UChatComposerActions
              composerActions={capabilities.composerActions ?? []}
              threadContextTags={threadContextTags}
              isRunning={isRunning}
              submitDisabled={isSendDisabled}
              submitLabel={t("chat.thread.actions.send")}
              composerEndTools={slots?.ComposerTools ? <slots.ComposerTools inputRef={composerInput} disabled={isComposerDisabled} threadId={activeThreadId} /> : null}
              onComposerAction={onComposerAction}
              onRemoveThreadContextTag={onRemoveThreadContextTag}
              onSubmit={() => {
                prepareSubmission();
                return onSend();
              }}
              onCancelSend={onCancelSend}
              onComposerAttachmentsChange={
                onComposerAttachmentsChange
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
}

// UChatComposerActions renders the attachment, knowledge-base, and send
// buttons without coupling to any specific runtime implementation.
function UChatComposerActions({
  composerActions,
  threadContextTags,
  isRunning,
  submitDisabled,
  submitDisabledReason,
  submitLabel,
  composerTools,
  composerEndTools,
  onComposerAction,
  onRemoveThreadContextTag,
  onSubmit,
  onCancelSend,
  onComposerAttachmentsChange,
}: {
  composerActions: ChatComposerAction[];
  threadContextTags: ChatThreadContextTag[];
  isRunning: boolean;
  submitDisabled: boolean;
  submitDisabledReason?: string;
  submitLabel: string;
  onComposerAction: (action: ChatComposerAction) => void | Promise<void>;
  onRemoveThreadContextTag?: (
    tag: ChatThreadContextTag,
  ) => void | Promise<void>;
  composerTools?: React.ReactNode;
  composerEndTools?: React.ReactNode;
  onSubmit: () => void | Promise<void>;
  onCancelSend?: () => void | Promise<void>;
  onComposerAttachmentsChange: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingAttachmentAction, setPendingAttachmentAction] =
    useState<ChatComposerAction | null>(null);
  const primaryActionLabel = isRunning
    ? t("chat.thread.composer.cancelGeneration")
    : submitLabel;

  const handleAction = (action: ChatComposerAction) => {
    if (action.disabled) {
      return;
    }

    if (action.kind === "attachment") {
      setPendingAttachmentAction(action);
      fileInputRef.current?.click();
      return;
    }

    if (action.kind === "command") {
      void onComposerAction(action);
    }
  };

  const menuItems = composerActions.map((action) => ({
    id: action.id,
    label: action.label,
    title: action.title,
    disabled: action.disabled,
    children: action.children?.map((child) => ({
      id: child.id,
      label: child.label,
      title: child.title,
      disabled: child.disabled,
      leadingIcon: child.id.includes("knowledge-base") ? (
        <LibraryBig className="h-4 w-4" />
      ) : child.id.includes("role") ? (
        <UserRound className="h-4 w-4" />
      ) : child.id.includes("context-summary") ? (
        <MessageSquareText className="h-4 w-4" />
      ) : child.kind === "attachment" ? (
        <Paperclip className="h-4 w-4" />
      ) : null,
    })),
    leadingIcon: action.id.includes("knowledge-base") ? (
      <LibraryBig className="h-4 w-4" />
    ) : action.id.includes("role") ? (
      <UserRound className="h-4 w-4" />
    ) : action.id.includes("workspace") ? (
      <Folder className="h-4 w-4" />
    ) : action.id.includes("context-summary") ? (
      <MessageSquareText className="h-4 w-4" />
    ) : action.kind === "attachment" ? (
      <Paperclip className="h-4 w-4" />
    ) : null,
  }));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-cloudy-4/55 px-4 pb-3.5 pt-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 pl-1 text-xs text-text-tertiary">
        {composerActions.length > 0 ? (
          <DropdownMenu
            items={menuItems}
            onSelect={(item) => {
              const directAction =
                composerActions.find((action) => action.id === item.id) ??
                composerActions
                  .flatMap((action) => action.children ?? [])
                  .find((action) => action.id === item.id);

              if (directAction) {
                handleAction(directAction);
              }
            }}
            trigger={
              <button
                type="button"
                className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border/70 bg-surface-primary/90 text-text-secondary transition-all duration-150 hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary"
                title="Composer menu"
                aria-label="Composer menu"
              >
                <Plus className="h-4 w-4" />
              </button>
            }
          />
        ) : null}
        {composerTools}

        {threadContextTags.map((tag) => (
          <Tooltip key={tag.id} text={tag.tooltip ?? tag.label} placement="top">
            <Badge
              variant="primary"
              size="sm"
              className="gap-1.5 border border-primary/20 bg-primary/10 pr-1 text-primary shadow-none"
            >
              {tag.kind === "role" && tag.avatarSrc ? (
                <img
                  src={tag.avatarSrc}
                  alt=""
                  className="h-4 w-4 rounded-full object-cover"
                  draggable={false}
                />
              ) : (
                <LibraryBig className="h-3.5 w-3.5" />
              )}
              <span className="max-w-28 truncate">{tag.label}</span>
              {tag.removable ? (
                <button
                  type="button"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full text-primary/80 transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none"
                  aria-label={`Remove ${tag.label}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void onRemoveThreadContextTag?.(tag);
                  }}
                >
                  <X className="h-3 w-3" />
                </button>
              ) : null}
            </Badge>
          </Tooltip>
        ))}

        <input
          ref={fileInputRef}
          type="file"
          accept={pendingAttachmentAction?.accept}
          multiple={pendingAttachmentAction?.multiple ?? true}
          className="hidden"
          onChange={(event) => {
            const selectedFiles = Array.from(event.target.files ?? []);
            const files =
              pendingAttachmentAction?.attachmentKind === "image"
                ? selectedFiles.filter(isImageFile)
                : selectedFiles;
            onComposerAttachmentsChange(files);
            event.currentTarget.value = "";
          }}
        />
      </div>

      <div className="flex min-w-0 max-w-full items-center gap-2.5">
        {composerEndTools}
        <Tooltip
          text={!isRunning ? submitDisabledReason ?? "" : ""}
          placement="top"
        >
          <button
            type="button"
            disabled={!isRunning && submitDisabled}
            onClick={() => {
              if (isRunning) {
                void onCancelSend?.();
                return;
              }

              void onSubmit();
            }}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink text-text-inverted transition-all duration-150 hover:scale-[1.02] hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-primary disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={primaryActionLabel}
            title={primaryActionLabel}
          >
            {isRunning ? (
              <Square className="h-3.5 w-3.5 fill-current" />
            ) : (
              <ArrowUp className="h-4 w-4" />
            )}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
