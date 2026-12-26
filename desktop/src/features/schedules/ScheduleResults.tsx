import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useChatRuntime } from "@/features/chat/core/runtime";
import { get } from "@/shared/lib/request";
import type { ScheduleTarget } from "@/shared/platform/desktopRuntime";
import { Button } from "@/shared/ui/Button";
import { Modal } from "@/shared/ui/Modal";

type Result = {
  id: string;
  planId: string;
  title?: string;
  scheduledAt: number | null;
  recordedAt: number;
  reminder?: string;
  status: string;
  reason?: string;
  threadId: string | null;
  runId: string | null;
  delivery?: { event: string; status: string };
};

async function loadResults(target: ScheduleTarget | undefined, signal: AbortSignal) {
  if (!target) return (await get<{ results: Result[] }>("/schedules/results", { signal })).results;
  const { planId, occurrenceId } = target;
  const result = await get<Result>(
    "/schedules/" + encodeURIComponent(planId) + "/occurrences/" + encodeURIComponent(occurrenceId),
    { signal },
  );
  if (result.planId !== planId || result.id !== occurrenceId) throw Error("Mismatched schedule result");
  return [result];
}

export default function ScheduleResults({ target, onClose }: { target?: ScheduleTarget; onClose: () => void }) {
  const { t, i18n } = useTranslation(undefined, { keyPrefix: "app.scheduleResults" });
  const runtime = useChatRuntime();
  const navigate = useNavigate();
  const [results, setResults] = useState<Result[] | null>();
  const [opening, setOpening] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    active.current = request;
    setResults(undefined);
    void loadResults(target, request.signal).then(
      items => { if (!request.signal.aborted) setResults(items); },
      () => { if (!request.signal.aborted) setResults(null); },
    );
    return () => request.abort();
  }, [target]);

  async function openThread(id: string) {
    const request = active.current;
    if (!request || request.signal.aborted || opening) return;
    setOpening(id);
    setFailed(undefined);
    try {
      // Recheck the signed-in owner's thread before changing the active composer.
      await runtime.refreshThread(id);
      if (request.signal.aborted) return;
      await runtime.selectThread(id);
      if (request.signal.aborted) return;
      onClose();
      void navigate("/chat");
    } catch {
      if (!request.signal.aborted) {
        setOpening(undefined);
        setFailed(id);
      }
    }
  }

  return (
    <Modal open onClose={onClose} title={t(target ? "detail" : "title")} footer={null} width={500}>
      {!results?.length ? (
        <p role="status" className="text-text-secondary">
          {t(results === null ? "unavailable" : results ? "empty" : "loading")}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {results.map(item => {
            const date = new Date(item.scheduledAt ?? item.recordedAt);
            const thread = item.threadId;
            return (
              <li key={item.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h3 className="min-w-0 break-words font-medium">{item.title || t("detail")}</h3>
                  <time className="text-xs text-text-tertiary" dateTime={date.toISOString()}>
                    {date.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                </div>
                {item.reminder && <p className="whitespace-pre-wrap break-words">{item.reminder}</p>}
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-secondary">
                  <span>{t(["status." + item.status, "unknown"])}</span>
                  <span>
                    {t(item.delivery?.event === "approval" ? "approvalNotification" : "notification")}
                    {" · "}{t(["delivery." + item.delivery?.status, "noReceipt"])}
                  </span>
                </div>
                {item.reason && <p className="text-xs text-text-secondary">{item.reason}</p>}
                {thread && item.runId && (
                  <Button variant="secondary" size="xs" disabled={!!opening} onClick={() => void openThread(thread)}>
                    {t(opening === thread ? "opening" : "open")}
                  </Button>
                )}
                {failed && failed === thread && <p role="alert" className="text-xs text-danger-text">{t("openFailed")}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
