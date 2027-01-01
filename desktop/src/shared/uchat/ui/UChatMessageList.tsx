"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { useTranslation } from "react-i18next";
import { Button, Skeleton } from "@/shared/ui";
import type { ChatMessage } from "../core";
import type { UChatMessageFocus } from "./UChatThreadView";
import { UChatWelcomeEmptyState } from "./UChatWelcomeEmptyState";

const resolveMessagePresentationKey = (
  message: ChatMessage,
  messageIndex: number,
) =>
  message.role === "assistant" && message.parentId
    ? `${message.threadId}:assistant:${message.parentId}:${messageIndex}`
    : message.id;

const windowingThreshold = 40;
const column = "mx-auto w-full max-w-3xl px-4 sm:px-6 lg:px-8 xl:max-w-4xl";

export type UChatHistory = {
  olderCount: number;
  hasOlder: boolean;
  loading: boolean;
  error: boolean;
  loadOlder: () => void;
};

function HistoryHeader({ context: history }: { context?: UChatHistory }) {
  const { t } = useTranslation();
  // Keep the same measured header height when the last page arrives.
  const [reserved] = useState(history?.hasOlder);
  return (
    <div className="pt-[var(--mira-workspace-header-height)]">
      <div className={reserved || history?.hasOlder ? "flex h-10 items-center justify-center" : "h-4"}>
        {history?.hasOlder && (
          <Button
            variant="ghost"
            size="xs"
            disabled={history.loading}
            onClick={history.loadOlder}
            aria-live="polite"
          >
            {history.loading ? t("common.status.loading") : history.error
              ? t("chat.thread.history.retryOlder")
              : t("chat.thread.history.loadOlder")}
          </Button>
        )}
      </div>
    </div>
  );
}

const spacers = {
  Header: HistoryHeader,
  Footer: () => <div className="h-[12.5rem]" />,
};

type ReadingPosition = {
  top: number;
  anchor?: { id: string; offset: number };
};

function readingPosition(viewport: HTMLElement): ReadingPosition {
  const top = viewport.scrollTop;
  const edge = viewport.getBoundingClientRect().top;
  for (const item of viewport.querySelectorAll<HTMLElement>("[data-uchat-item]")) {
    const rect = item.getBoundingClientRect();
    if (rect.bottom > edge) {
      return { top, anchor: { id: item.dataset.uchatItem!, offset: edge - rect.top } };
    }
  }
  return { top };
}

function focusTarget(message: HTMLElement, focus: UChatMessageFocus) {
  // A history refresh may have removed the target. Fall back to its own
  // message, never another activity with a matching display name.
  if (focus.approvalId) {
    const approval = message.querySelector<HTMLElement>("[data-uchat-approval-id]");
    return approval?.dataset.uchatApprovalId === focus.approvalId ? approval : message;
  }
  if (focus.activityId) {
    return Array.from(message.querySelectorAll<HTMLElement>("[data-durable-activity-id]"))
      .find(item => item.dataset.durableActivityId === focus.activityId) ?? message;
  }
  if (focus.textId) {
    return Array.from(message.querySelectorAll<HTMLElement>("[data-durable-text-id]"))
      .find(item => item.dataset.durableTextId === focus.textId) ?? message;
  }
  return message;
}

export type UChatMessageListHandle = { followTail: () => void };

type Props = {
  activeThreadId: string | null;
  messages: ChatMessage[];
  focus?: UChatMessageFocus;
  history?: UChatHistory;
  loading: boolean;
  welcome: boolean;
  running: boolean;
  children: (
    message: ChatMessage,
    index: number,
    key: string,
    requestLayout: () => void,
    focus?: UChatMessageFocus,
  ) => ReactNode;
};

export const UChatMessageList = forwardRef<UChatMessageListHandle, Props>(function UChatMessageList(
  { activeThreadId, messages, focus, history, loading, welcome, running, children }, ref,
) {
  const virtual = messages.length > windowingThreshold || Boolean(messages.length && history?.hasOlder);
  const firstItemIndex = history?.olderCount ?? 0;
  const awayFromTop = useRef(false);
  const viewportRef = useRef<HTMLElement | null>(null);
  // Virtuoso delivers its ref in a passive effect. A stale null callback
  // must not clear the short list's already-mounted ref on a thread switch.
  const setViewport = useCallback((node: HTMLElement | Window | null) => {
    if (node instanceof HTMLElement) viewportRef.current = node;
  }, []);
  const virtuoso = useRef<VirtuosoHandle>(null);
  const content = useRef<HTMLDivElement>(null);
  const reading = useRef(new Map<string, ReadingPosition>());
  // Capture once on entry. Streaming updates must not recompute the starting
  // index or search the full history while someone reads an earlier message.
  const start = useMemo(() => {
    const saved = activeThreadId ? reading.current.get(activeThreadId) : undefined;
    const anchor = saved?.anchor;
    const index = virtual && anchor ? messages.findIndex(m => m.id === anchor.id) : -1;
    return {
      saved: virtual && index < 0 ? undefined : saved,
      location: index >= 0
        ? { index, offset: anchor?.offset }
        : { index: "LAST" as const, align: "end" as const },
    };
  }, [activeThreadId, virtual, loading]);
  const loadingThread = useRef<string | null>(null);
  const fade = useRef(false);
  const follow = useRef(true);
  const tailTop = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const [handled, setHandled] = useState<UChatMessageFocus>();
  const pending = !loading && focus?.threadId === activeThreadId &&
    (focus.threadId !== handled?.threadId || focus.requestId !== handled.requestId)
    ? focus : undefined;
  const targetIndex = pending ? messages.findIndex(m => m.id === pending.messageId) : -1;

  const scheduleTail = useCallback(() => {
    if (!follow.current || frame.current !== null) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      const viewport = viewportRef.current;
      if (follow.current && viewport) {
        viewport.scrollTop = viewport.scrollHeight;
        tailTop.current = viewport.scrollTop;
      }
    });
  }, []);
  useImperativeHandle(ref, () => ({
    followTail() {
      follow.current = true;
      tailTop.current = viewportRef.current?.scrollTop ?? null;
      if (activeThreadId) reading.current.delete(activeThreadId);
      scheduleTail();
    },
  }), [activeThreadId, scheduleTail]);

  const onScroll = (event: UIEvent<HTMLElement>) => {
    if (loading) return;
    const viewport = event.currentTarget;
    // Chromium can anchor down while a new reply or its receipt grows
    // faster than the viewport moves. A larger gap alone is not a scroll up.
    const advancing = follow.current && tailTop.current !== null && viewport.scrollTop >= tailTop.current;
    const gap = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    follow.current = !pending && (advancing || gap <= 48);
    tailTop.current = follow.current ? viewport.scrollTop : null;
    if (advancing && gap > 0) scheduleTail();
    if (!activeThreadId) return;
    if (follow.current) reading.current.delete(activeThreadId);
    else reading.current.set(activeThreadId, readingPosition(viewport));

    // Virtuoso can measure index zero before jumping to LAST. Only a return
    // to the top from lower down can request a page, once per crossing.
    if (!history?.hasOlder) return;
    const atTop = viewport.scrollTop <= 8;
    const reachedTop = atTop && awayFromTop.current;
    awayFromTop.current = !atTop;
    if (reachedTop && !follow.current && !pending && !history.loading && !history.error) {
      history.loadOlder();
    }
  };

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const loaded = activeThreadId !== null && loadingThread.current === activeThreadId;
    loadingThread.current = loading ? activeThreadId : null;
    awayFromTop.current = false;
    if (loading) return;
    follow.current = !start.saved;
    tailTop.current = null;
    if (!virtual && viewport) viewport.scrollTop = start.saved?.top ?? viewport.scrollHeight;
    if (loaded) fade.current = true;
    // Short histories use native scroll anchoring. Virtuoso reports height
    // changes directly, including images and expanding process disclosures.
    const observer = !virtual && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(scheduleTail) : null;
    if (content.current) observer?.observe(content.current);
    return () => {
      observer?.disconnect();
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [activeThreadId, loading, virtual, scheduleTail, start]);

  useEffect(() => {
    if (!fade.current) return;
    fade.current = false;
    if (!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      (content.current ?? viewportRef.current)?.animate?.([{ opacity: 0 }, { opacity: 1 }], {
        duration: 120, easing: "ease-out",
      });
    }
  }, [activeThreadId, loading]);

  useLayoutEffect(() => {
    if (!loading) scheduleTail();
  }, [activeThreadId, messages, running, loading, scheduleTail]);

  const cancelFocus = useRef<(() => void) | null>(null);
  const focusRow = useCallback((item: HTMLDivElement | null) => {
    // The ref attaches only to the exact row. Removing it on a thread or
    // request change cancels the pending focus before it can steal input.
    cancelFocus.current?.();
    cancelFocus.current = null;
    if (!item || !pending) return;

    let observer: MutationObserver | undefined;
    const reveal = () => {
      // Virtuoso initially measures an invisible window. Chromium ignores
      // focus() there, so wait for the list's visibility style to clear.
      if (getComputedStyle(item).visibility === "hidden") {
        if (!observer && viewportRef.current) {
          observer = new MutationObserver(reveal);
          observer.observe(viewportRef.current, {
            subtree: true, attributes: true, attributeFilter: ["style"],
          });
        }
        return;
      }
      observer?.disconnect();
      const row = item.querySelector<HTMLElement>("[data-uchat-message-id]");
      if (!row || row.dataset.uchatMessageId !== pending.messageId) return;
      const target = focusTarget(row, pending);
      target.scrollIntoView?.({ block: "center" });
      target.focus({ preventScroll: true });
      setHandled(pending);
    };
    const request = window.requestAnimationFrame(reveal);
    cancelFocus.current = () => {
      window.cancelAnimationFrame(request);
      observer?.disconnect();
    };
  }, [pending]);

  useLayoutEffect(() => {
    if (!pending || targetIndex < 0) return;
    follow.current = false;
    if (!virtual) return;
    // Rapid consecutive jumps can leave the previous row mounted. Check the
    // requested ID in the current window before deciding to skip an index jump.
    const items = viewportRef.current?.querySelectorAll<HTMLElement>("[data-uchat-item]");
    if (!items || !Array.from(items).some(item => item.dataset.uchatItem === pending.messageId)) {
      virtuoso.current?.scrollToIndex({ index: targetIndex, align: "center" });
    }
  }, [targetIndex, pending, virtual]);

  // A route can deliver its intent after Virtuoso has already queued its
  // initial jump to LAST. If that window wins, seek the still-pending row
  // when the range is known. Stop listening once the exact row has focus.
  const seekPending = useCallback(({ startIndex, endIndex }: { startIndex: number; endIndex: number }) => {
    const absolute = firstItemIndex + targetIndex;
    if (pending && targetIndex >= 0 && (absolute < startIndex || absolute > endIndex)) {
      virtuoso.current?.scrollToIndex({ index: targetIndex, align: "center" });
    }
  }, [firstItemIndex, pending, targetIndex]);

  const renderRow = (absoluteIndex: number, message: ChatMessage) => {
    // Virtuoso offsets item keys and content, but scrollToIndex, focus and
    // the host's streaming tail all use positions in the loaded array.
    const index = absoluteIndex - firstItemIndex;
    const key = resolveMessagePresentationKey(message, absoluteIndex);
    return (
      <div
        key={key}
        ref={index === targetIndex ? focusRow : undefined}
        data-uchat-item={message.id}
        className={virtual ? column : undefined}
      >
        {children(message, index, key, scheduleTail, index === targetIndex ? pending : undefined)}
      </div>
    );
  };

  if (virtual) {
    return (
      <Virtuoso
        key={activeThreadId}
        ref={virtuoso}
        scrollerRef={setViewport}
        aria-busy={false}
        className="stable-scrollbar min-h-0 min-w-0 flex-1 bg-surface-secondary"
        components={spacers}
        context={history}
        firstItemIndex={firstItemIndex}
        data={messages}
        defaultItemHeight={96}
        increaseViewportBy={200}
        initialTopMostItemIndex={targetIndex >= 0 ? { index: targetIndex, align: "center" } : start.location}
        onScroll={onScroll}
        rangeChanged={pending ? seekPending : undefined}
        totalListHeightChanged={scheduleTail}
        computeItemKey={(i, message) => resolveMessagePresentationKey(message, i)}
        itemContent={renderRow}
      />
    );
  }

  return (
    <div
      ref={setViewport}
      onScroll={onScroll}
      aria-busy={loading}
      className="stable-scrollbar relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-secondary"
    >
      <div
        key={activeThreadId ?? "empty-thread"}
        className="flex min-h-0 flex-1 flex-col bg-surface-secondary pt-[var(--mira-workspace-header-height)]"
      >
        {loading && <ThreadLoadingSkeleton />}
        <div ref={content} className={`${column} flex flex-1 flex-col pb-[12.5rem] pt-4`}>
          <div className={welcome ? "hidden" : undefined}>
            <UChatWelcomeEmptyState activeThreadId={activeThreadId} isVisible={welcome} />
          </div>
          {messages.map((message, index) => renderRow(index + firstItemIndex, message))}
        </div>
      </div>
    </div>
  );
});

function ThreadLoadingSkeleton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 500);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="uchat-thread-loading-skeleton"
      className="pointer-events-none absolute inset-x-0 bottom-0 top-[var(--mira-workspace-header-height)] overflow-hidden px-4 pt-6 motion-safe:animate-pulse sm:px-6 lg:px-8 [mask-image:linear-gradient(to_bottom,black_0%,black_calc(100%_-_15rem),transparent_calc(100%_-_7rem))]"
    >
      {Array.from({ length: 10 }, (_, index) => (
        <div key={index} className="mb-10 flex flex-col gap-7">
          <div className="flex justify-end">
            <Skeleton animate={false} radius="full" height={12} width={index % 2 ? "44%" : "32%"} className="!bg-text-primary/10" />
          </div>
          <div className="flex items-start gap-3">
            <Skeleton.Circle animate={false} size={26} className="shrink-0 !bg-text-primary/10" />
            <div className="min-w-0 flex-1 space-y-3 pt-2">
              {(index % 2 ? [76, 90, 62] : [88, 96, 81, 47]).map(width => (
                <Skeleton key={width} animate={false} radius="full" height={10} width={width + "%"} className="!bg-text-primary/[0.07]" />
              ))}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
