import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  MemoryChatCommand,
  MemoryChatRequest,
  MemoryChatTarget,
  MemoryChatView,
} from "@ui-chat-mira/core";
import { messageBinding } from "@/features/trajectory/identity";
import { ApiError, ErrorCodes, post } from "@/shared/lib/request";
import type { ChatMessage } from "@/shared/uchat/core";
import { readActivity } from "@/shared/uchat/ui/durableActivityPresentation";
import { Button } from "@/shared/ui/Button";
import { PreferenceReceipt } from "./PreferenceReceipt";

export const MemorySourceNavigation = createContext<
  | ((threadId: string, userMessageId: string, signal: AbortSignal) => Promise<boolean | undefined>)
  | undefined
>(undefined);

// Only a public root call can locate the host receipt. No rendered model text,
// tool payload or copied data can confer authority to perform an action.
export function MemoryChatOutput({
  message,
  onRequestLayout,
}: {
  message: ChatMessage;
  onRequestLayout?: () => void;
}) {
  const owner = messageBinding(message);
  if (!owner) return null;
  const targets = new Map<number, MemoryChatTarget>();
  for (const part of message.parts) {
    const event = readActivity(part);
    if (
      event?.kind !== "tool" ||
      event.toolId !== "memory" ||
      event.status !== "completed" ||
      event.parentConversationId !== undefined ||
      event.parentTaskId !== undefined ||
      event.taskId <= 0 ||
      event.id !== "tool:" + event.taskId ||
      !/^[a-f0-9]{64}$/.test(event.callId)
    )
      continue;
    targets.set(event.taskId, {
      threadId: owner.threadId,
      runId: owner.runId,
      taskId: event.taskId,
      callId: event.callId,
    });
  }
  return Array.from(targets.values(), (target) => (
    <MemoryReceipt
      key={JSON.stringify([message.id, target])}
      target={target}
      streaming={message.status === "streaming" || message.status === "pending"}
      onRequestLayout={onRequestLayout}
    />
  ));
}

function MemoryReceipt({
  target,
  streaming,
  onRequestLayout,
}: {
  target: MemoryChatTarget;
  streaming: boolean;
  onRequestLayout?: () => void;
}) {
  const { t } = useTranslation();
  const navigate = useContext(MemorySourceNavigation);
  const [view, setView] = useState<MemoryChatView>();
  const [uncertain, setUncertain] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  const region = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  // The parent remounts on any binding change. Text deltas and replay of
  // this same activity should not refetch, or reset a pending confirmation.
  const [binding] = useState(target);
  const send = useCallback(
    async (
      command: MemoryChatCommand,
      token?: string,
      choice?: string,
      inspect?: (result: MemoryChatView, signal: AbortSignal) => Promise<void>,
    ) => {
      if (request.current || (command !== "open" && !token)) return;
      const ticket = new AbortController();
      request.current = ticket;
      setBusy(true);
      const body: MemoryChatRequest = {
        target: binding,
        ...(token && { token }),
        ...(choice && { choice }),
      };
      try {
        const result = await post<MemoryChatView>("/memory/chat/" + command, body, {
          signal: ticket.signal,
        });
        if (ticket.signal.aborted) return;
        setView(result);
        setUncertain(false);
        if (inspect) await inspect(result, ticket.signal);
      } catch (error) {
        if (ticket.signal.aborted) return;
        if (
          error instanceof ApiError &&
          (error.code === "MEMORY_UNAVAILABLE" ||
            error.code === ErrorCodes.NOT_FOUND ||
            error.code === ErrorCodes.FORBIDDEN ||
            error.code === ErrorCodes.UNAUTHORIZED)
        ) {
          // A completed activity can precede the persisted message during streaming.
          // Recheck only on settlement. Missing or inaccessible receipts confer no actions.
          setView(inspect ? { state: "missing", action: "source" } : undefined);
          setUncertain(false);
          return;
        }
        // A lost response may follow a successful write. Re-open the receipt;
        // never resend a confirmation until the host offers a new action.
        setUncertain(true);
      } finally {
        if (request.current === ticket) {
          request.current = undefined;
          setBusy(false);
        }
      }
    },
    [binding],
  );

  useEffect(() => {
    void send("open");
    return () => {
      request.current?.abort();
      request.current = undefined;
    };
  }, [send]);

  const wasStreaming = useRef(streaming);
  useEffect(() => {
    if (wasStreaming.current && !streaming && !request.current) {
      wasStreaming.current = false;
      if (!view || uncertain) void send("open");
    }
  }, [streaming, send, view, uncertain, busy]);

  const layout = useRef(onRequestLayout);
  layout.current = onRequestLayout;
  useLayoutEffect(() => {
    if (view || uncertain) layout.current?.();
    if (!busy && restore.current) {
      const fallback = restore.current;
      restore.current = null;
      if (
        document.activeElement === document.body ||
        region.current?.contains(document.activeElement)
      ) {
        (region.current ?? fallback).focus({ preventScroll: true });
      }
    }
  }, [view, uncertain, busy]);

  const perform = (command: MemoryChatCommand, token?: string, choice?: string) => {
    if (request.current) return;
    if (region.current?.contains(document.activeElement)) {
      // "Just this time" removes the entire receipt. Keep keyboard navigation
      // at the original reply even when there is no next button.
      restore.current =
        region.current.closest<HTMLElement>("[data-uchat-message-id]") ?? region.current;
    }
    void send(command, token, choice);
  };
  const act = (command: MemoryChatCommand, choice?: string) =>
    perform(command, command === "open" ? undefined : view?.token, choice);

  const openSource = () => {
    const original = view?.source;
    if (!navigate || original?.type !== "conversation") return;
    // Recheck the host binding on click in case the source was removed
    // while this response was on screen.
    void send("open", undefined, undefined, async (latest, signal) => {
      const source = latest.source;
      if (
        source?.type !== "conversation" ||
        source.threadId !== original.threadId ||
        source.userMessageId !== original.userMessageId
      )
        return;
      const found = await navigate(source.threadId, source.userMessageId, signal);
      if (found === false && !signal.aborted) setView({ state: "missing", action: "source" });
    });
  };

  const compact =
    "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-text-secondary";
  const actions = "flex flex-wrap items-center gap-2";
  const retry = t("chat.thread.memory.retry");
  const unavailable = t("chat.thread.memory.unavailable");
  const source = view?.source;
  const origin =
    source?.type === "manual" ? (
      t("chat.thread.memory.manual")
    ) : source?.type === "conversation" && navigate ? (
      <Button variant="link" disabled={busy} onClick={openSource} title={source.title}>
        {t("chat.thread.memory.original")}
      </Button>
    ) : null;

  function content() {
    if (uncertain)
      return (
        <div className={compact}>
          <span role="alert">{t("chat.thread.memory.uncertain")}</span>
          <Button variant="link" onClick={() => act("open")} disabled={busy}>
            {retry}
          </Button>
        </div>
      );
    if (!view || view.state === "none") return null;
    switch (view.state) {
      case "preferences": {
        const rows = view.preferences?.filter((item) => item.state !== "once");
        if (!rows?.length) return null;
        return (
          <div className="space-y-2">
            {rows.map((item, index) => (
              <PreferenceReceipt key={item.token ?? index} item={item} busy={busy} onAction={perform} />
            ))}
          </div>
        );
      }
      case "choose":
        return (
          <>
            <p>{t("chat.thread.memory.choose")}</p>
            {view.token &&
              view.choices?.map((choice) => (
                <button
                  key={choice.id}
                  type="button"
                  disabled={busy}
                  className="block w-full rounded-ui-control border border-border px-3 py-2 text-left hover:bg-surface-secondary focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50"
                  onClick={() => act("select", choice.id)}
                >
                  {choice.content}
                </button>
              ))}
          </>
        );
      case "scope": {
        const update = view.action === "correct";
        if (
          !view.token ||
          !view.content?.trim() ||
          (update ? !view.previousContent?.trim() : view.action !== "remember")
        )
          return <span className={compact}>{t("chat.thread.memory.expired")}</span>;

        return (
          <>
            <p className="font-medium">
              {update ? t("chat.thread.memory.scope") : t("chat.thread.memory.independent")}
            </p>
            <dl className="space-y-1.5">
              {update ? (
                <div>
                  <dt className="text-xs text-text-secondary">{t("chat.thread.memory.previous")}</dt>
                  <dd className="whitespace-pre-wrap">{view.previousContent}</dd>
                </div>
              ) : view.choices?.length ? (
                <div>
                  <dt className="text-xs text-text-secondary">{t("chat.thread.memory.retained")}</dt>
                  {view.choices.map((item) => (
                    <dd key={item.id} className="whitespace-pre-wrap">{item.content}</dd>
                  ))}
                </div>
              ) : null}
              <div>
                <dt className="text-xs text-text-secondary">
                  {update ? t("chat.thread.memory.replacement") : t("chat.thread.memory.addition")}
                </dt>
                <dd className="whitespace-pre-wrap">{view.content}</dd>
              </div>
            </dl>
            <div className={actions}>
              <Button size="sm" disabled={busy} onClick={() => act("once")}>
                {t("chat.thread.memory.once")}
              </Button>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => act("apply")}>
                {update ? t("chat.thread.memory.apply") : t("chat.thread.memory.add")}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => act("cancel")}>
                {t("chat.thread.memory.cancel")}
              </Button>
            </div>
          </>
        );
      }
      case "preview":
        return (
          <>
            {view.changed && <p role="status">{t("chat.thread.memory.changed")}</p>}
            <p className="font-medium">{t("chat.thread.memory.confirm")}</p>
            <p>
              {t("chat.thread.memory.stop")} · {view.content}
            </p>
            {!!view.affected?.length && (
              <p>
                {t("chat.thread.memory.affected")} ·{" "}
                {view.affected.join(t("chat.thread.memory.separator"))}
              </p>
            )}
            {!!view.retained?.length && (
              <p>
                {t("chat.thread.memory.retained")} ·{" "}
                {view.retained.join(t("chat.thread.memory.separator"))}
              </p>
            )}
            <p className="text-xs text-text-secondary">{t("chat.thread.memory.preserved")}</p>
            {view.token && (
              <div className={actions}>
                <Button size="sm" disabled={busy} onClick={() => act("cancel")}>
                  {t("chat.thread.memory.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  onClick={() => act("confirm")}
                >
                  {t("chat.thread.memory.forget")}
                </Button>
              </div>
            )}
          </>
        );
      case "done":
        return (
          <div className={compact}>
            <span>
              {view.action === "forget"
                ? t("chat.thread.memory.forgotten")
                : view.action === "correct"
                  ? t("chat.thread.memory.updated")
                  : t("chat.thread.memory.remembered")}
            </span>
            {view.token && (
              <>
                ·{" "}
                <Button variant="link" disabled={busy} onClick={() => act("undo")}>
                  {t("chat.thread.memory.undo")}
                </Button>
              </>
            )}
            {origin && view.action !== "forget" && <>· {origin}</>}
          </div>
        );
      case "failed":
        return (
          <div className={compact}>
            <span role="alert">
              {view.retry === "undo"
                ? t("chat.thread.memory.undoFailed")
                : view.action === "forget"
                  ? t("chat.thread.memory.forgetFailed")
                  : view.action === "correct"
                    ? t("chat.thread.memory.updateFailed")
                    : t("chat.thread.memory.rememberFailed")}
            </span>
            {view.token && (
              <Button variant="link" disabled={busy} onClick={() => act("retry")}>
                {retry}
              </Button>
            )}
          </div>
        );
      case "source":
        return (
          <div className={compact}>
            {source?.type === "conversation" && navigate && <span>{source.title}</span>}
            {origin || unavailable}
          </div>
        );
      case "missing":
        return (
          <span className={compact}>
            {view.action === "source" ? unavailable : t("chat.thread.memory.missing")}
          </span>
        );
      case "expired":
        return <span className={compact}>{t("chat.thread.memory.expired")}</span>;
      case "cancelled":
        return <span className={compact}>{t("chat.thread.memory.cancelled")}</span>;
      case "undone":
        return <span className={compact}>{t("chat.thread.memory.undone")}</span>;
    }
  }

  const children = content();
  if (!children) return null;
  const prompt =
    !uncertain &&
    (view?.state === "choose" || view?.state === "scope" || view?.state === "preview");
  return (
    <div
      ref={region}
      tabIndex={-1}
      role="group"
      aria-label={t("chat.thread.memory.title")}
      data-memory-state={uncertain ? "unverified" : view?.state}
      aria-live="polite"
      aria-busy={busy}
      className={
        "mt-2 min-w-0 max-w-full [overflow-wrap:anywhere] text-text-primary focus-visible:outline-none " +
        (prompt ? "w-fit space-y-2 border-l-2 border-border pl-3 text-sm" : "")
      }
    >
      {children}
    </div>
  );
}
