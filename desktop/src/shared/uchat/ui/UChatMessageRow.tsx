"use client";

import React, { useLayoutEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  AlertCircle,
  Copy,
  ChevronDown,
  LoaderCircle,
  FileUp,
  PencilLine,
  RefreshCcw,
  X,
} from "lucide-react";
import { ContextReceiptView } from "./ContextReceiptView";
import { projectActivity, type ActivitySegment } from "./durableActivityPresentation";
import {
  ProcessDisclosureScope,
  UChatProcessDisclosure,
  useProcessDisclosureChoice,
} from "./UChatProcessDisclosure";
import {
  UChatProcessViewport,
  UChatDurableActivity,
  UChatDurableOutcome,
  UChatDurableOutcomeLabel,
} from "./UChatDurableActivity";
import type { ChatMessage, ChatMessagePresentationHints, ChatMessagePart } from "../core";
import MarkdownText from "@/shared/ui/MarkdownText";
import { Button } from "@/shared/ui";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { message as uiMessage } from "@/shared/ui/Message";
import {
  getVisibleExecutionSources,
  type UChatExecutionProgressDetail,
  type UChatExecutionSourceDetail,
} from "./executionParsers";
import type { RagSourceLike } from "./ragTypes";
import { UChatAssistantAvatar, UChatAssistantBubbleShell, UChatUserBubbleShell } from "./UChatMessageBubbleShells";
import { UChatExecutionTrace } from "./UChatExecutionTrace";
import { resolveUChatTypingLabel, type UChatAgentUIController } from "./UChatAgentControls";
import { UChatAgentMessageStatus } from "./UChatAgentMessageStatus";
import { useUChatMessageTrace } from "./UChatMessageTrace";
import { UChatToolTrace } from "./UChatToolTrace";
import { visibleChatToolTraceEntries } from "./browserToolTrace";
import type { UChatThreadSlots } from "./UChatThreadSlots";
import { workspaceReferenceRehypePlugins, WORKSPACE_REFERENCE_TAG } from "./workspaceReferenceMarkdown";
import type { UChatMessageFocus } from "./UChatThreadView";

const actionButtonClassName =
  "inline-flex h-chat-action w-chat-action items-center justify-center rounded-full border border-border/70 bg-surface-primary/92 text-text-secondary transition-colors hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";

const messageMarkdownClassName =
  "space-y-chat-markdown-block text-chat-message [&_h1]:mb-chat-markdown-heading-bottom [&_h1]:mt-chat-markdown-heading-top [&_h1]:text-chat-markdown-h1 [&_h2]:mb-chat-markdown-heading-bottom [&_h2]:mt-chat-markdown-heading-top [&_h2]:text-chat-markdown-h2 [&_h3]:mb-chat-markdown-heading-bottom [&_h3]:mt-chat-markdown-heading-top [&_h3]:text-chat-markdown-h3 [&_h4]:mb-chat-markdown-heading-bottom [&_h4]:mt-chat-markdown-heading-top [&_h4]:text-chat-markdown-h4 [&_h5]:mb-chat-markdown-heading-bottom [&_h5]:mt-chat-markdown-heading-top [&_h5]:text-chat-markdown-h5 [&_h6]:mb-chat-markdown-heading-bottom [&_h6]:mt-chat-markdown-heading-top [&_h6]:text-chat-markdown-h6 [&_li]:py-chat-markdown-list-item-y [&_p]:leading-chat-markdown-paragraph";

export type ImagePreviewState = {
  src: string;
};

export type DisplayMessagePart = Exclude<ChatMessagePart, { type: "data" }>;

type EditingAttachmentPart = Extract<DisplayMessagePart, { type: "image" | "file" }>;

export type MessageEdit = {
  id: string;
  draftText: string;
  originalText: string;
  removed: ReadonlySet<number>;
};

const attachmentPlaceholderPattern = /\[(?:Image|File) attachment:[^\]]+\]/g;

const stripAttachmentPlaceholders = (text: string) =>
  text.replace(attachmentPlaceholderPattern, "").replace(/\n{3,}/g, "\n\n");

const collapseDisplayParts = (
  parts: ChatMessagePart[],
): DisplayMessagePart[] => {
  const collapsed: DisplayMessagePart[] = [];

  for (const part of parts) {
    if (part.type === "data") {
      continue;
    }

    const lastPart = collapsed.at(-1);
    if (part.type === "text" && lastPart?.type === "text") {
      const sanitizedText = stripAttachmentPlaceholders(part.text);
      if (!sanitizedText) {
        continue;
      }

      lastPart.text += sanitizedText;
      continue;
    }

    if (part.type === "text") {
      const sanitizedText = stripAttachmentPlaceholders(part.text);
      if (!sanitizedText) {
        continue;
      }

      collapsed.push({ type: "text", text: sanitizedText });
      continue;
    }

    collapsed.push(part);
  }

  return collapsed;
};

function UChatWaitingDots() {
  return (
    <span
      className="inline-flex items-center gap-1"
      data-uchat-waiting-dots="true"
      aria-hidden="true"
    >
      <span className="h-1.5 w-1.5 motion-safe:animate-pulse rounded-full bg-text-secondary/85" />
      <span
        className="h-1.5 w-1.5 motion-safe:animate-pulse rounded-full bg-text-secondary/85"
        style={{ animationDelay: "120ms" }}
      />
      <span
        className="h-1.5 w-1.5 motion-safe:animate-pulse rounded-full bg-text-secondary/85"
        style={{ animationDelay: "240ms" }}
      />
    </span>
  );
}

function imageAttachmentLabel(part: Extract<ChatMessagePart, { type: "image" }>, t: TFunction) {
  const name = part.name?.trim();
  if (name) return name;

  // Only display a path filename. Data URLs, blob IDs and query strings are not labels.
  if (!/^(data|blob):/i.test(part.source)) {
    const filename = part.source.split(/[?#]/, 1)[0].split("/").pop()?.trim();
    if (filename && /\.[a-z0-9]+$/i.test(filename)) return filename;
  }
  return t("chat.thread.actions.imageAttachment");
}

// MessagePartContent renders one canonical message part into visible content.
function MessagePartContent({
  t,
  part,
  preferMarkdownForText,
  isStreamingText = false,
  resolveAttachmentSource,
  onPreviewImage,
  onLoadMedia,
  message,
  WebLink,
  ReferenceLink,
}: {
  t: TFunction;
  part: ChatMessagePart;
  preferMarkdownForText: boolean;
  isStreamingText?: boolean;
  resolveAttachmentSource: (value: string) => string;
  onPreviewImage: (value: ImagePreviewState) => void;
  onLoadMedia?: () => void;
  message: ChatMessage;
  ReferenceLink?: UChatThreadSlots["WorkspaceReferenceLink"];
  WebLink?: UChatThreadSlots["WebLink"];
}) {
  const { id, threadId } = message;
  const referenceMarkdown = useMemo(() => {
    if (!ReferenceLink && !WebLink) return {};
    return {
      ...(ReferenceLink && { rehypePlugins: workspaceReferenceRehypePlugins }),
      components: {
        ...(ReferenceLink && {
          [WORKSPACE_REFERENCE_TAG]: (props: Record<string, unknown>) => (
            <ReferenceLink message={{ id, threadId }} href={String(props.href ?? "")}>
              {props.children as React.ReactNode}
            </ReferenceLink>
          ),
        }),
        ...(WebLink && {
          a: ({ href, children }: React.ComponentProps<"a">) => (
            <WebLink key={href} threadId={threadId} href={href ?? ""}>{children}</WebLink>
          ),
        }),
      },
    };
  }, [ReferenceLink, WebLink, id, threadId]);
  if (part.type === "text") {
    if (preferMarkdownForText) {
      return (
        <MarkdownText
          mode={isStreamingText ? "streaming" : "static"}
          isAnimating={isStreamingText}
          className={messageMarkdownClassName}
          {...referenceMarkdown}
        >
          {part.text}
        </MarkdownText>
      );
    }

    return <p className="whitespace-pre-wrap break-words">{part.text}</p>;
  }

  if (part.type === "image") {
    const imageUrl = resolveAttachmentSource(part.source);
    return (
      <button
        type="button"
        className="mb-2 block max-w-[min(100%,22rem)] overflow-hidden rounded-[14px] border border-border/70 bg-surface-primary shadow-[0_1px_2px_rgba(15,23,42,0.05)]"
        onClick={() => onPreviewImage({ src: imageUrl })}
      >
        <img
          src={imageUrl}
          alt={imageAttachmentLabel(part, t)}
          className="block max-h-[18rem] min-h-24 w-full cursor-zoom-in object-cover"
          onLoad={onLoadMedia}
          draggable={false}
        />
      </button>
    );
  }

  if (part.type === "file") {
    return (
      <div className="mb-2 inline-flex max-w-full items-center gap-2 rounded-2xl border border-border/70 bg-surface-primary/92 px-3 py-2 text-xs text-text-secondary shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <FileUp className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate font-medium text-text-primary">
          {part.name}
        </span>
      </div>
    );
  }

  return null;
}

// The store preserves untouched message references. Keep a stable disclosure
// provider and shallow memo boundary around each row, not a custom comparator
// that could ignore a new approval, edit or navigation callback.
export const UChatScopedMessageRow = React.memo(function UChatScopedMessageRow({
  disclosureChoices, ...props
}: React.ComponentProps<typeof UChatMessageRow> & { disclosureChoices: Map<string, boolean> }) {
  const runId = (props.message.metadata?.agent as { runId?: string } | undefined)?.runId;
  const scopeKey = JSON.stringify([props.message.threadId, runId ?? props.message.id]);
  const scope = useMemo(() => ({ key: scopeKey, choices: disclosureChoices }), [scopeKey, disclosureChoices]);
  return (
    <ProcessDisclosureScope.Provider value={scope}>
      <UChatMessageRow {...props} />
    </ProcessDisclosureScope.Provider>
  );
});

// UChatMessageRow renders either a user or assistant message row from the
// canonical message model.
function UChatMessageRow({
  presentationKey,
  message,
  focus,
  isActiveRunMessage,
  assistantAvatarSrc,
  assistantDisplayName,
  assistantTypingLabel,
  agent,
  editInput,
  editingUserMessage,
  messagePresentation,
  resolveAttachmentSource,
  onPreviewImage,
  onOpenProgressDetail,
  onOpenSourceDetail,
  onRegenerate,
  onEditUserMessage,
  onRequestEditUserMessage,
  onUpdateEditUserMessage,
  onResetEditUserMessage,
  onRemoveEditAttachment,
  onCancelEditUserMessage,
  onRequestScrollToBottom,
  slots,
}: {
  presentationKey: string;
  message: ChatMessage;
  focus?: UChatMessageFocus;
  isActiveRunMessage: boolean;
  assistantAvatarSrc?: string | null;
  assistantDisplayName?: string;
  assistantTypingLabel?: string;
  agent?: UChatAgentUIController;
  editInput: React.MutableRefObject<HTMLTextAreaElement | null>;
  editingUserMessage: MessageEdit | null;
  onRemoveEditAttachment: (id: string, index: number) => void;
  messagePresentation: ChatMessagePresentationHints;
  resolveAttachmentSource: (value: string) => string;
  onPreviewImage: (value: ImagePreviewState) => void;
  onOpenProgressDetail: (detail: UChatExecutionProgressDetail) => void;
  onOpenSourceDetail: (detail: UChatExecutionSourceDetail) => void;
  onRegenerate?: (messageId: string) => void | Promise<void>;
  onEditUserMessage?: (
    messageId: string,
    text: string,
    parts?: DisplayMessagePart[],
  ) => void | Promise<void>;
  onRequestEditUserMessage?: (messageId: string, text: string) => void;
  onUpdateEditUserMessage?: (messageId: string, text: string) => void;
  onResetEditUserMessage?: (messageId: string) => void;
  onCancelEditUserMessage?: () => void;
  onRequestScrollToBottom: () => void;
  slots?: UChatThreadSlots;
}) {
  const { t } = useTranslation();
  const copyText = React.useRef<string | null>(null);
  const messageTrace = useUChatMessageTrace(message);
  const metadataSources = Array.isArray(
    message.metadata?.rag &&
      typeof message.metadata.rag === "object" &&
      !Array.isArray(message.metadata.rag)
      ? (message.metadata.rag as { sources?: unknown }).sources
      : undefined,
  )
    ? (((message.metadata?.rag as { sources?: unknown }).sources ??
        []) as RagSourceLike[])
    : [];
  const sources = getVisibleExecutionSources(metadataSources, messageTrace.steps);
  const textAndMediaParts = useMemo(
    () => collapseDisplayParts(message.parts),
    [message.parts],
  );
  const failurePresentation = messageTrace.failurePresentation;
  const toolTraceEntries = message.toolTrace ?? [];
  const hasExecutionTrace = messageTrace.hasTrace;
  const visibleToolTraceEntries = visibleChatToolTraceEntries(
    toolTraceEntries,
    hasExecutionTrace,
  );
  const preferMarkdownForText =
    messagePresentation.preferMarkdownForText !== false;
  const MessageExtensions = slots?.MessageExtensions;
  const ActivityAction=slots?.DurableActivityAction;
  const hasDurableParts = message.role === "assistant" &&
    message.parts.some(p => p.type === "data" && (p.name === "durable-activity" || p.name === "durable-binding"));
  const durablePresentation = useMemo(() => projectActivity(message.parts), [message.parts]);
  const hasDurableOutcome = hasDurableParts && durablePresentation.segments.some(s => s.kind === "outcome");
  const agentMetadata = message.metadata?.agent as { status?: string } | undefined;
  const isUnsettled = isActiveRunMessage || message.status === "pending" || message.status === "streaming" ||
    agentMetadata?.status === "running" || agentMetadata?.status === "waiting_approval";
  const turnProcess = hasDurableParts && !isUnsettled && message.status === "complete"
    ? durablePresentation.turnProcess : undefined;
  const activeGeneration = hasDurableParts && isActiveRunMessage && !durablePresentation.outcome
    ? durablePresentation.generation : undefined;
  const [chosenProcessOpen, setProcessOpen] = useProcessDisclosureChoice("turn:" + (turnProcess?.key ?? "pending"), false);
  const processOpen = !turnProcess?.collapsible || chosenProcessOpen;
  const { segments } = durablePresentation;
  // While streaming, only prose followed by activity is known to be intermediate.
  // Leave the trailing reply outside until the native answer boundary arrives.
  const processEnd = turnProcess?.processKeys.size ??
    segments.reduce((end, segment, index) => segment.kind === "activity" ? index + 1 : end, 0);
  const revealProcess = Boolean(focus && segments.slice(0, processEnd).some(segment =>
    (segment.kind === "content" && segment.part.type === "text" && focus.textId !== undefined && segment.part.id === focus.textId) ||
    (segment.kind === "activity" && segment.items.some(item => item.id === focus.activityId))
  ));
  const renderSegment = (segment: ActivitySegment) => (
    segment.kind === "activity" ? <UChatDurableActivity items={segment.items} thinking={segment.thinking} owners={durablePresentation.childLabels}
      focus={focus?.activityId?{activityId:focus.activityId,requestId:focus.requestId}:undefined}
      action={ActivityAction?activity=><ActivityAction message={message} activity={activity}/>:undefined} />
      : segment.kind === "outcome" ? <UChatDurableOutcome item={segment.item} />
      : <div data-durable-text-id={segment.part.type==="text"?segment.part.id:undefined} tabIndex={segment.part.type==="text"&&segment.part.id?-1:undefined} className="rounded-ui-control focus:outline-none"><MessagePartContent t={t} part={segment.part}
          preferMarkdownForText={preferMarkdownForText}
          isStreamingText={message.status === "streaming" && isActiveRunMessage && segment.part.type === "text" && segment.part.id?.startsWith("partial:") === true}
          resolveAttachmentSource={resolveAttachmentSource}
          onPreviewImage={onPreviewImage} onLoadMedia={onRequestScrollToBottom}
          message={message} WebLink={slots?.WebLink} ReferenceLink={slots?.WorkspaceReferenceLink} /></div>
  );
  useLayoutEffect(() => {
    if (turnProcess && revealProcess) setProcessOpen(true);
  }, [turnProcess?.key, focus?.requestId, revealProcess]);
  const assistantContentParts = message.role === "assistant" &&
    message.status === "streaming" && textAndMediaParts.length === 0
      ? ([{ type: "text", text: "" }] satisfies ChatMessagePart[])
      : textAndMediaParts;

  if (message.role === "user") {
    const isEditingThisMessage = editingUserMessage?.id === message.id;

    if (isEditingThisMessage && editingUserMessage) {
      return (
        <div data-uchat-message-id={message.id} tabIndex={-1} className="group flex justify-end px-0 py-chat-message-row-y sm:py-chat-message-row-y-sm">
          <div
            className="flex w-full min-w-0 flex-col items-end"
          >
            <InlineUserMessageEditor
              editorRef={editInput}
              parts={textAndMediaParts}
              value={editingUserMessage.draftText}
              removed={editingUserMessage.removed}
              onRemoveAttachment={index => onRemoveEditAttachment(message.id, index)}
              resolveAttachmentSource={resolveAttachmentSource}
              onChange={(value) => onUpdateEditUserMessage?.(message.id, value)}
              onCancel={() => onCancelEditUserMessage?.()}
              onSubmit={(nextParts) => {
                onCancelEditUserMessage?.();
                void onEditUserMessage?.(
                  message.id,
                  editingUserMessage.draftText,
                  nextParts,
                );
              }}
              onReset={() => onResetEditUserMessage?.(message.id)}
            />
          </div>
        </div>
      );
    }

    return (
      <div data-uchat-message-id={message.id} tabIndex={-1} className="group flex justify-end px-0 py-chat-message-row-y sm:py-chat-message-row-y-sm">
        <div className="flex w-full min-w-0 flex-col items-end">
          <UChatUserBubbleShell>
            {textAndMediaParts.map((part, index) => (
              <MessagePartContent
                message={message}
                WebLink={slots?.WebLink}
                t={t}
                key={`${presentationKey}-${part.type}-${index}`}
                part={part}
                preferMarkdownForText={preferMarkdownForText}
                resolveAttachmentSource={resolveAttachmentSource}
                onPreviewImage={onPreviewImage}
                onLoadMedia={onRequestScrollToBottom}
              />
            ))}
          </UChatUserBubbleShell>
          <div className=" transition-all duration-150 opacity-0 group-hover:opacity-100 group-hover:flex group-hover:items-center group-hover:gap-chat-action-gap">
            <button
              type="button"
              className="mt-chat-action-top inline-flex h-chat-action w-chat-action items-center justify-center rounded-full border border-border/70 bg-surface-primary/92 text-text-secondary transition-colors hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
              onClick={() => {
                const content = textAndMediaParts
                  .filter(
                    (
                      part,
                    ): part is Extract<ChatMessagePart, { type: "text" }> =>
                      part.type === "text",
                  )
                  .map((part) => part.text)
                  .join("\n");
                void copyTextToClipboard(content)
                  .then((ok) => {
                    uiMessage[ok ? "success" : "error"](
                      ok
                        ? t("chat.thread.actions.copySuccess")
                        : t("chat.thread.actions.copyFailed"),
                    );
                  })
                  .catch(() => {
                    uiMessage.error(t("chat.thread.actions.copyFailed"));
                  });
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            {onEditUserMessage ? (
              <button
                type="button"
                className="mt-chat-action-top inline-flex h-chat-action w-chat-action items-center justify-center rounded-full border border-border/70 bg-surface-primary/92 text-text-secondary transition-colors hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                onClick={() => {
                  const content = textAndMediaParts
                    .filter(
                      (
                        part,
                      ): part is Extract<ChatMessagePart, { type: "text" }> =>
                        part.type === "text",
                    )
                    .map((part) => part.text)
                    .join("\n");
                  onRequestEditUserMessage?.(message.id, content);
                }}
                aria-label={t("chat.thread.actions.edit")}
                title={t("chat.thread.actions.edit")}
              >
                <PencilLine className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  const identity = slots?.assistantIdentity?.(message);
  return (
    <div data-uchat-message-id={message.id} tabIndex={-1} className="group flex justify-start rounded-ui-control px-0 py-chat-message-row-y focus:outline-none sm:py-chat-message-row-y-sm">
      <div className="flex w-full items-start gap-chat-avatar-gap">
        {identity?.avatar ?? <UChatAssistantAvatar src={assistantAvatarSrc} name={assistantDisplayName} />}
        <div className="min-w-0 flex-1">
          {identity && <div className="mb-1 truncate text-xs font-medium text-text-secondary">{identity.name}</div>}
          {!hasDurableParts && <UChatExecutionTrace
            messageId={message.id}
            steps={messageTrace.steps}
            answerTextVisible={textAndMediaParts.some(part => part.type === "text" && part.text.trim().length > 0)}
            onOpenDetail={onOpenProgressDetail}
          />}
          <UChatAssistantBubbleShell>
            {textAndMediaParts.length === 0 && isActiveRunMessage && !durablePresentation.hasActivity && !hasDurableOutcome && !activeGeneration ? (
              <div role="status" className="flex h-chat-avatar items-center gap-2 text-sm text-text-secondary">
                <UChatWaitingDots />
                <span className="sr-only">
                  {resolveUChatTypingLabel({
                    controller: agent,
                    agentRunningLabel: t("chat.thread.agent.running"),
                    assistantTypingLabel:
                      assistantTypingLabel ?? t("chat.thread.assistantTyping"),
                  })}
                </span>
              </div>
            ) : null}

            {turnProcess && (
              <button
                type="button"
                data-durable-outcome="answered"
                data-uchat-turn-process={turnProcess.key}
                aria-expanded={processOpen}
                disabled={!turnProcess.collapsible}
                onClick={() => setProcessOpen(!processOpen)}
                className="mb-2 flex min-h-8 w-full min-w-0 items-center gap-1 border-b border-border/60 bg-transparent pb-2 text-left text-chat-trace text-text-tertiary enabled:hover:text-text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
              >
                <UChatDurableOutcomeLabel item={turnProcess.outcome} hasChildQuestion={turnProcess.hasChildQuestion} />
                {turnProcess.collapsible && <ChevronDown className={`size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-100 ${processOpen ? "rotate-180" : ""}`} aria-hidden="true" />}
              </button>
            )}
            {hasDurableParts ? (
              <>
                {processEnd > 0 && (
                  <UChatProcessDisclosure open={processOpen} immediate={revealProcess} processRow={!!turnProcess}>
                    <UChatProcessViewport running={isActiveRunMessage && message.status === "streaming"}
                      focusRequest={revealProcess ? focus?.requestId : undefined}>
                      {segments.slice(0, processEnd).map(segment => (
                        <React.Fragment key={segment.key}>{renderSegment(segment)}</React.Fragment>
                      ))}
                    </UChatProcessViewport>
                  </UChatProcessDisclosure>
                )}
                {segments.slice(processEnd).map(segment => turnProcess && segment.kind === "outcome" ? null : (
                  <UChatProcessDisclosure key={segment.key} open answerRow={turnProcess?.answerKeys.has(segment.key)}>
                    {renderSegment(segment)}
                  </UChatProcessDisclosure>
                ))}
              </>
            ) : assistantContentParts.map((part, index) => (
              <MessagePartContent
                message={message}
                WebLink={slots?.WebLink}
                t={t}
                key={`${presentationKey}-${part.type}-${index}`}
                part={part}
                preferMarkdownForText={preferMarkdownForText}
                isStreamingText={message.status === "streaming" && isActiveRunMessage}
                resolveAttachmentSource={resolveAttachmentSource}
                onPreviewImage={onPreviewImage}
                onLoadMedia={onRequestScrollToBottom}
              />
            ))}

            {hasDurableParts && durablePresentation.outcome?.contextReceipt && (
              <ContextReceiptView receipt={durablePresentation.outcome.contextReceipt} />
            )}

            {activeGeneration && (
              <div role="status" data-durable-generation-id={activeGeneration.id}
                className={`my-2 flex items-center gap-2 text-chat-trace text-text-tertiary ${activeGeneration.status === "generating" ? "first:my-0 first:min-h-chat-avatar" : ""}`}>
                {activeGeneration.status === "generating" ? (
                  <>
                    <UChatWaitingDots />
                    <span className="sr-only">{t("chat.thread.durableActivity.generation.generating")}</span>
                  </>
                ) : (
                  <>
                    <LoaderCircle className="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                    {t("chat.thread.durableActivity.generation." + activeGeneration.status)}
                  </>
                )}
              </div>
            )}

            {MessageExtensions ? (
              <MessageExtensions
                message={message}
                placement="content"
                copyText={copyText}
                onPreviewImage={(src) => onPreviewImage({ src })}
                onRequestLayout={onRequestScrollToBottom}
              />
            ) : null}

            {failurePresentation && !hasDurableOutcome ? (
              <div
                className={`${
                  textAndMediaParts.length > 0 ? "mt-3" : ""
                } inline-flex max-w-full items-start gap-2 rounded-2xl border border-warning-border bg-warning-soft px-3 py-2.5 text-sm text-warning-text`}
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0">
                  <div className="font-medium">{failurePresentation.title}</div>
                  {failurePresentation.detail ? (
                    <div className="mt-1 break-words text-xs text-warning-text/90">
                      {failurePresentation.detail}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {(!hasDurableOutcome || agentMetadata?.status === "waiting_approval") && (
              <UChatAgentMessageStatus
                message={message}
                hideFailedStatus={Boolean(failurePresentation)}
                controller={agent}
              />
            )}

            {!hasDurableParts && visibleToolTraceEntries.length > 0 ? (
              <UChatToolTrace
                entries={visibleToolTraceEntries}
                resolveAttachmentSource={resolveAttachmentSource}
                onPreviewImage={(src) => onPreviewImage({ src })}
              />
            ) : null}
          </UChatAssistantBubbleShell>

          {!isUnsettled && <div className="mt-chat-action-top flex items-center gap-chat-action-gap pl-chat-action-left">
            {MessageExtensions ? (
              <MessageExtensions
                message={message}
                placement="actions"
                onPreviewImage={(src) => onPreviewImage({ src })}
                onRequestLayout={onRequestScrollToBottom}
              />
            ) : null}
            <button
              type="button"
              className={actionButtonClassName}
              aria-label={t("chat.thread.actions.copy")}
              onClick={() => {
                const content = copyText.current ?? textAndMediaParts
                  .filter(
                    (
                      part,
                    ): part is Extract<ChatMessagePart, { type: "text" }> =>
                      part.type === "text",
                  )
                  .map((part) => part.text)
                  .join("\n");
                void copyTextToClipboard(content)
                  .then((ok) => {
                    uiMessage[ok ? "success" : "error"](
                      ok
                        ? t("chat.thread.actions.copySuccess")
                        : t("chat.thread.actions.copyFailed"),
                    );
                  })
                  .catch(() => {
                    uiMessage.error(t("chat.thread.actions.copyFailed"));
                  });
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            {onRegenerate ? (
              <button
                type="button"
                onClick={() => {
                  void onRegenerate(message.id);
                }}
                className={actionButtonClassName}
                aria-label={t("chat.thread.actions.regenerate")}
                title={t("chat.thread.actions.regenerate")}
              >
                <RefreshCcw className="h-3.5 w-3.5" />
              </button>
            ) : null}

            {sources.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  onOpenSourceDetail({
                    messageId: message.id,
                    sources,
                  })
                }
                className="inline-flex h-7 items-center gap-2 rounded-[10px] border border-border/70 bg-surface-primary/92 px-3 text-[12px] text-text-secondary transition-colors hover:border-border hover:bg-surface-primary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
              >
                <span>{t("chat.thread.sources.title")}</span>
                <span className="text-text-tertiary">{sources.length}</span>
              </button>
            ) : null}
          </div>}
        </div>
      </div>
    </div>
  );
}

function InlineUserMessageEditor({
  editorRef,
  removed,
  onRemoveAttachment,
  parts,
  value,
  resolveAttachmentSource,
  onChange,
  onCancel,
  onSubmit,
  onReset,
}: {
  editorRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  removed: ReadonlySet<number>;
  onRemoveAttachment: (index: number) => void;
  parts: DisplayMessagePart[];
  value: string;
  resolveAttachmentSource: (value: string) => string;
  onChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: (parts: DisplayMessagePart[]) => void | Promise<void>;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  // Use the original attachment index even when images and files are grouped.
  const visibleAttachmentParts = parts
    .filter((part): part is EditingAttachmentPart => part.type === "image" || part.type === "file")
    .map((part, index) => ({ part, index }))
    .filter(({ index }) => !removed.has(index));

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    editor.style.height = "auto";
    const contentHeight = Math.max(44, Math.min(editor.scrollHeight, 192));
    editor.style.height = `${contentHeight}px`;
    editor.style.overflowY = editor.scrollHeight > 192 ? "auto" : "hidden";
  }, [value]);

  const nextParts: DisplayMessagePart[] = [];
  if (value.trim()) nextParts.push({ type: "text", text: value.trim() });
  nextParts.push(...visibleAttachmentParts.map(({ part }) => part));

  return (
    <div className="w-full rounded-ui-panel border border-border/80 bg-surface-secondary/85 p-2 shadow-shadow-sm">
      <div className="space-y-2">
        <div className="rounded-ui-control border border-border bg-surface-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.45)] transition-colors focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
          <textarea
            ref={editorRef}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                onCancel();
              }

              if (event.key === "Enter" && event.ctrlKey) {
                event.preventDefault();
                void onSubmit(nextParts);
              }
            }}
            rows={1}
            className="min-h-[44px] max-h-48 w-full resize-none rounded-ui-control border-0 bg-transparent px-3 py-2 text-[14px] leading-5 text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-0"
            placeholder={t("chat.thread.actions.edit")}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {visibleAttachmentParts.length > 0 ? (
            <div className="min-w-0 flex-1 rounded-ui-control border border-border/60 bg-surface-primary/75 p-1.5">
              <div className="flex flex-wrap gap-1.5">
                {visibleAttachmentParts.map(({ part, index }) => {
                  if (part.type !== "image") return null;
                  const imageUrl = resolveAttachmentSource(part.source);
                  const label = imageAttachmentLabel(part, t);
                  const attachmentKey = `${part.type}-${index}`;

                  return (
                    <div
                      key={attachmentKey}
                      className="group relative h-10 w-10 overflow-hidden rounded-ui-control border border-border/60 bg-surface-primary shadow-[0_1px_2px_rgba(15,23,42,0.05)]"
                    >
                      <img
                        src={imageUrl}
                        alt={label}
                        className="h-full w-full object-cover"
                        draggable={false}
                      />
                      <button
                        type="button"
                        className="absolute right-0.5 top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/55 text-white/95 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                        aria-label={t("common.actions.delete")}
                        title={t("common.actions.delete")}
                        onClick={() => onRemoveAttachment(index)}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                      <span className="absolute inset-x-0 bottom-0 truncate bg-black/35 px-1 py-0.5 text-[9px] text-white/95 opacity-0 transition-opacity group-hover:opacity-100">
                        {label}
                      </span>
                    </div>
                  );
                })}

                {visibleAttachmentParts.map(({ part, index }) => part.type === "file" && (
                  <div
                    key={`${part.type}-${index}`}
                    className="inline-flex min-w-[8.5rem] max-w-full items-center gap-2 rounded-ui-control border border-border/60 bg-surface-primary px-2.5 py-1.5 text-xs text-text-secondary"
                  >
                    <FileUp className="h-4 w-4 shrink-0" />
                    <span className="block truncate">{part.name}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div />
          )}
          <div className="flex flex-shrink-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="min-w-[4.5rem] justify-center"
              onClick={onReset}
            >
              {t("common.actions.reset")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="min-w-[4.5rem] justify-center"
              onClick={onCancel}
            >
              {t("common.actions.cancel")}
            </Button>
            <Button
              variant="primary"
              size="sm"
              className="min-w-[4.5rem] justify-center"
              onClick={() => void onSubmit(nextParts)}
            >
              {t("common.actions.save")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
