"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  ChatComposerAction,
  ChatComposerState,
  ChatMessage,
  ChatMessagePresentationHints,
  ChatRunStatus,
  ChatRuntimeCapabilities,
  ChatThreadContextTag,
} from "../core";
import ImagePreviewOverlay from "@/shared/ui/ImagePreviewOverlay";
import { type UChatExecutionProgressDetail, type UChatExecutionSourceDetail } from "./executionParsers";
import { type UChatAgentUIController } from "./UChatAgentControls";
import { UChatRagProgressDetailDrawer } from "./UChatRagProgressDetailDrawer";
import { UChatRagSourceDetailDrawer } from "./UChatRagSourceDetailDrawer";
import { UChatThreadHeader } from "./UChatThreadHeader";
import type { UChatThreadSlots } from "./UChatThreadSlots";
import { UChatComposer } from "./UChatComposer";
import { UChatMessageList, type UChatHistory, type UChatMessageListHandle } from "./UChatMessageList";
import {
  UChatScopedMessageRow,
  type DisplayMessagePart,
  type ImagePreviewState,
  type MessageEdit,
} from "./UChatMessageRow";

const shellClassName =
  "relative flex h-full min-h-0 flex-col overflow-hidden bg-surface-secondary text-text-primary";

const backdropOrbsClassName =
  "pointer-events-none absolute inset-0 overflow-hidden";

const emptyMessagePresentation: ChatMessagePresentationHints = {};

export type UChatMessageFocus = {
  threadId: string;
  messageId: string;
  activityId?: string;
  approvalId?: string;
  textId?: string;
  requestId: number;
};

export type UChatThreadViewProps = {
  activeThreadId: string | null;
  focus?: UChatMessageFocus;
  history?: UChatHistory;
  title: string;
  messages: ChatMessage[];
  composer: ChatComposerState;
  runStatus: ChatRunStatus;
  threadStatus: "idle" | "loading" | "ready" | "error";
  capabilities: ChatRuntimeCapabilities;
  placeholder: string;
  isComposerDisabled?: boolean;
  isSendDisabled: boolean;
  onComposerTextChange: (value: string) => void;
  onComposerAttachmentsChange: (files: File[]) => void;
  onComposerAttachmentsAppend?: (files: File[]) => void | Promise<void>;
  onComposerAttachmentRemove?: (attachmentId: string) => void | Promise<void>;
  onSend: () => void | Promise<void>;
  onCancelSend?: () => void | Promise<void>;
  onRegenerate?: (messageId: string) => void | Promise<void>;
  onEditUserMessage?: (
    messageId: string,
    text: string,
    parts?: DisplayMessagePart[],
  ) => void | Promise<void>;
  onComposerAction: (action: ChatComposerAction) => void | Promise<void>;
  threadContextTags: ChatThreadContextTag[];
  onRemoveThreadContextTag?: (
    tag: ChatThreadContextTag,
  ) => void | Promise<void>;
  resolveAttachmentSource: (value: string) => string;
  assistantAvatarSrc?: string | null;
  assistantDisplayName?: string;
  assistantTypingLabel?: string;
  agent?: UChatAgentUIController;
  /** Optional app-owned editor replacing the default textarea. */
  renderComposerEditor?: (props: {
    inputRef: React.RefObject<HTMLTextAreaElement>;
    value: string;
    placeholder: string;
    disabled: boolean;
    onChange: (value: string) => void;
    onSubmit: () => void;
    onPasteFiles: (files: File[]) => void | Promise<void>;
  }) => React.ReactNode;
  /** Optional app-owned content rendered in a panel above the composer. */
  composerSuggestion?: React.ReactNode;
  slots?: UChatThreadSlots;
};

// UChatThreadView is the pure presentational thread surface. It receives a
// fully prepared view model and emits user intents through callbacks.
export function UChatThreadView(props: UChatThreadViewProps) {
  const {
    activeThreadId, focus, title, messages, runStatus, threadStatus, capabilities,
    onRegenerate, onEditUserMessage, resolveAttachmentSource, assistantAvatarSrc,
    assistantDisplayName, assistantTypingLabel, agent, slots,
  } = props;
  const list = useRef<UChatMessageListHandle>(null);
  const HeaderCorner = slots?.HeaderCorner;
  const isRunning = runStatus.type === "running";
  const isHydratingPersistedThread =
    activeThreadId !== null && threadStatus === "loading" && messages.length === 0;
  const showWelcomeEmptyState =
    (activeThreadId === null || !!slots?.Welcome) && threadStatus !== "loading" && messages.length === 0;
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(
    null,
  );
  const [selectedRagProgressDetail, setSelectedRagProgressDetail] =
    useState<UChatExecutionProgressDetail | null>(null);
  const [selectedRagSourceDetail, setSelectedRagSourceDetail] =
    useState<UChatExecutionSourceDetail | null>(null);
  const [editingUserMessage, setEditingUserMessage] = useState<MessageEdit | null>(null);
  const editInput = useRef<HTMLTextAreaElement | null>(null);
  // Focus only when editing starts, never when a recycled row mounts again.
  useLayoutEffect(() => {
    if (editingUserMessage?.id) editInput.current?.focus({ preventScroll: true });
  }, [editingUserMessage?.id]);

  const messagePresentation = capabilities.messagePresentation ?? emptyMessagePresentation;
  const openProgressDetail = useCallback((detail: UChatExecutionProgressDetail) => {
    setSelectedRagSourceDetail(null);
    setSelectedRagProgressDetail(detail);
  }, []);
  const openSourceDetail = useCallback((detail: UChatExecutionSourceDetail) => {
    setSelectedRagProgressDetail(null);
    setSelectedRagSourceDetail(detail);
  }, []);
  const requestEditUserMessage = useCallback((id: string, text: string) => {
    setEditingUserMessage({ id, draftText: text, originalText: text, removed: new Set() });
  }, []);
  const updateEditUserMessage = useCallback((id: string, text: string) => {
    setEditingUserMessage(current => current?.id === id ? { ...current, draftText: text } : current);
  }, []);
  const resetEditUserMessage = useCallback((id: string) => {
    setEditingUserMessage(current => current?.id === id ? { ...current, draftText: current.originalText, removed: new Set() } : current);
  }, []);
  const cancelEditUserMessage = useCallback(() => setEditingUserMessage(null), []);
  const removeEditAttachment = useCallback((id: string, index: number) => {
    setEditingUserMessage(current => current?.id === id
      ? { ...current, removed: new Set(current.removed).add(index) }
      : current);
  }, []);
  const disclosureChoices = useRef(new Map<string, boolean>());

  useEffect(() => {
    setEditingUserMessage(null);
    setSelectedRagProgressDetail(null);
    setSelectedRagSourceDetail(null);
  }, [activeThreadId]);

  return (
    <div className="h-full min-h-0 w-full">
      <div className={shellClassName}>
        <div className={backdropOrbsClassName} aria-hidden="true">
          <div className="absolute left-[-6rem] top-[-7rem] h-44 w-44 rounded-full bg-pampas-5/55 blur-3xl" />
          <div className="absolute right-[-8rem] top-10 h-52 w-52 rounded-full bg-pampas-4/60 blur-3xl" />
        </div>

        <div className="relative flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-surface-secondary">
            <UChatThreadHeader
              title={title}
              corner={HeaderCorner ? <HeaderCorner /> : undefined}
            />

            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
                <UChatMessageList
                  ref={list}
                  activeThreadId={activeThreadId}
                  messages={messages}
                  focus={focus}
                  history={props.history}
                  loading={isHydratingPersistedThread}
                  welcome={showWelcomeEmptyState}
                  running={isRunning}
                >
                  {(message, messageIndex, presentationKey, scheduleScrollToBottom, rowFocus) => {
                    const isActiveRunMessage = isRunning && messageIndex === messages.length - 1;
                    const metadata = message.metadata?.agent as { status?: string } | undefined;
                    return (
                      <UChatScopedMessageRow
                        key={presentationKey}
                        presentationKey={presentationKey}
                        disclosureChoices={disclosureChoices.current}
                        message={message}
                        focus={rowFocus}
                        isActiveRunMessage={isActiveRunMessage}
                        assistantAvatarSrc={assistantAvatarSrc}
                        assistantDisplayName={assistantDisplayName}
                        assistantTypingLabel={assistantTypingLabel}
                        agent={isActiveRunMessage || metadata?.status === "waiting_approval" ? agent : undefined}
                        editInput={editInput}
                        editingUserMessage={editingUserMessage?.id === message.id ? editingUserMessage : null}
                        messagePresentation={messagePresentation}
                        resolveAttachmentSource={resolveAttachmentSource}
                        onRequestScrollToBottom={scheduleScrollToBottom}
                        slots={slots}
                        onPreviewImage={setImagePreview}
                        onOpenProgressDetail={openProgressDetail}
                        onOpenSourceDetail={openSourceDetail}
                        onRegenerate={onRegenerate}
                        onEditUserMessage={onEditUserMessage}
                        onRequestEditUserMessage={requestEditUserMessage}
                        onUpdateEditUserMessage={updateEditUserMessage}
                        onResetEditUserMessage={resetEditUserMessage}
                        onRemoveEditAttachment={removeEditAttachment}
                        onCancelEditUserMessage={cancelEditUserMessage}
                      />
                    );
                  }}
                </UChatMessageList>
                <UChatComposer
                  {...props}
                  isRunning={isRunning}
                  showWelcomeEmptyState={showWelcomeEmptyState}
                  onPrepareSubmission={() => list.current?.followTail()}
                />
              </div>

              <UChatRagProgressDetailDrawer
                open={selectedRagProgressDetail !== null}
                detail={selectedRagProgressDetail}
                onClose={() => setSelectedRagProgressDetail(null)}
              />
              <UChatRagSourceDetailDrawer
                open={selectedRagSourceDetail !== null}
                detail={selectedRagSourceDetail}
                onClose={() => setSelectedRagSourceDetail(null)}
              />
            </div>
          </div>
        </div>
      </div>

      <ImagePreviewOverlay
        open={Boolean(imagePreview)}
        src={imagePreview?.src ?? null}
        onClose={() => setImagePreview(null)}
      />
    </div>
  );
}
