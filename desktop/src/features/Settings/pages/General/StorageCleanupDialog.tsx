import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  cleanupCategories, executeCleanup, previewCleanup,
  type CleanupCategory, type CleanupPreview, type CleanupResult, type CleanupSelection,
} from "@/shared/api/thread";
import { ApiError } from "@/shared/lib/request";
import { Button } from "@/shared/ui/Button";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { ModalShell } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import { formatFileSize } from "@/shared/utils/file";

const prefix = "settings.general.cleanup.";
const days = [30, 90, 180, 0] as const;
const defaults: CleanupSelection = { categories: ["temporary", "expired"], olderThanDays: 30 };

const isStale = (error: unknown) => error instanceof ApiError && error.code === "STORAGE_PREVIEW_STALE";

type Request = CleanupSelection & { retryToken?: string };
type View =
  | { step: "loading" }
  | { step: "select" | "confirm" | "running"; preview: CleanupPreview }
  | { step: "error"; message: "previewFailed" | "retryExpired" | "changed" | "executionFailed" }
  | { step: "result"; result: CleanupResult };

export default function StorageCleanupDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [request, setRequest] = useState<Request>(defaults);
  const [view, setView] = useState<View>({ step: "loading" });
  const { categories, olderThanDays, retryToken } = request;
  const preview = "preview" in view ? view.preview : null;
  const processing = view.step === "running";
  const confirm = processing || view.step === "confirm";
  const choosing = view.step === "select" || view.step === "loading";
  const confirmRef = useRef<HTMLDivElement>(null);
  const sending = useRef(false);

  function review(next: Request) {
    setView({ step: "loading" });
    setRequest(next);
  }

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const input = request.retryToken ? { retryToken: request.retryToken } : request;
    void previewCleanup(input, signal).then(
      data => { if (!signal.aborted) setView({ step: "select", preview: data }); },
      error => {
        if (signal.aborted) return;
        const expired = request.retryToken && isStale(error);
        setView({ step: "error", message: expired ? "retryExpired" : "previewFailed" });
      },
    );
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    if (confirm) confirmRef.current?.querySelector("button")?.focus();
  }, [confirm]);

  const selected = (key: CleanupCategory) => categories.includes(key);
  const hasHistory = selected("history") || selected("archived");
  const period = (age: number) => age ? t(prefix + "days", { days: age }) : t(prefix + "all");
  const dismiss = () => {
    if (view.step === "confirm") setView({ step: "select", preview: view.preview });
    else if (!processing) onClose();
  };

  async function execute() {
    if (view.step !== "confirm" || sending.current) return;
    sending.current = true;
    setView({ step: "running", preview: view.preview });
    try {
      const result = await executeCleanup(view.preview.token);
      setView({ step: "result", result });
      const mediaChanged = selected("media") && (result.cleaned > 0 || result.failed > 0);
      if (result.deletedThreads || mediaChanged) {
        window.dispatchEvent(new CustomEvent("uichat:threads-cleaned", { detail: { mediaChanged } }));
      }
    } catch (error) {
      setView({ step: "error", message: isStale(error) ? "changed" : "executionFailed" });
    } finally {
      sending.current = false;
    }
  }

  function confirmationText(snapshot: CleanupPreview) {
    const targets = cleanupCategories.filter(key => selected(key) && snapshot.categories[key].count);
    const list = targets.map(key => t(prefix + key) + " × " + snapshot.categories[key].count).join(" · ");
    const total = targets.reduce((sum, key) => sum + snapshot.categories[key].count, 0);
    return [
      list + " —",
      total > snapshot.selectedCount ? t(prefix + "overlap") : "",
      targets.some(key => key === "history" || key === "archived")
        ? t(prefix + "historyWarning", { range: period(olderThanDays) }) : "",
      targets.includes("logs") ? t(prefix + "logWarning") : "",
      targets.includes("media") ? t(prefix + "mediaWarning") : "",
      t(prefix + "irreversible"),
    ].filter(Boolean).join(" ");
  }

  const result = view.step === "result" ? view.result : undefined;
  const canRetry = result && result.failed > 0 && result.retryToken;
  return (
    <ModalShell
      open
      title={t(prefix + "label")}
      width={560}
      onClose={dismiss}
      closable={!processing}
      maskClosable={!confirm}
      footer={confirm ? null : (
        <>
          {choosing && (
            <div role="status" className="mr-auto min-w-0 text-xs text-text-secondary">
              {preview ? (
                <>
                  {t(prefix + "estimate")}{" "}
                  <strong className="whitespace-nowrap text-sm tabular-nums text-text-primary">
                    {formatFileSize(preview.estimatedBytes)}
                  </strong>
                </>
              ) : t(prefix + "scanning")}
            </div>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t(choosing ? "common.actions.cancel" : "common.actions.close")}
          </Button>
          {choosing && (
            <Button
              size="sm"
              variant="primary"
              disabled={!preview?.selectedCount || !categories.length}
              onClick={() => preview && setView({ step: "confirm", preview })}
            >
              {t(prefix + "review")}
            </Button>
          )}
          {view.step === "error" && view.message !== "retryExpired" && (
            <Button size="sm" variant="primary" onClick={() => review({ ...request })}>
              {t(prefix + "refresh")}
            </Button>
          )}
          {canRetry && (
            <Button size="sm" variant="primary" onClick={() => review({ ...request, retryToken: canRetry })}>
              {t(prefix + "reviewFailures")}
            </Button>
          )}
        </>
      )}
    >
      {view.step === "error" && <p role="alert">{t(prefix + view.message)}</p>}
      {result && (
        <div role="status" className="space-y-2">
          <p className="font-medium">
            {t(prefix + "released", { size: formatFileSize(result.releasedBytes) })}
          </p>
          <p>{t(prefix + "summary", { cleaned: result.cleaned, skipped: result.skipped, failed: result.failed })}</p>
          {result.deletedThreads > 0 && (
            <p>{t(prefix + "deleted", { threads: result.deletedThreads, messages: result.deletedMessages })}</p>
          )}
          {result.failed > 0 && <p className="text-warning-text">{t(prefix + (canRetry ? "partial" : "unavailable"))}</p>}
        </div>
      )}
      {confirm && preview && (
        <div ref={confirmRef}>
          <ConfirmDialog
            tone="danger"
            title={t(prefix + "confirmTitle", { total: preview.selectedCount })}
            description={confirmationText(preview)}
            cancelText={t("common.actions.cancel")}
            confirmText={t(prefix + "confirm")}
            loading={processing}
            loadingText={t(prefix + "running")}
            onCancel={dismiss}
            onConfirm={execute}
          />
        </div>
      )}
      {choosing && (
        <>
          {retryToken && <p className="mb-2 text-sm text-text-secondary">{t(prefix + "failedOnly")}</p>}
          <fieldset disabled={Boolean(retryToken)} aria-busy={!preview} className="divide-y divide-border">
            {cleanupCategories.map(key => {
              const info = preview?.categories[key];
              if (retryToken && (!selected(key) || !info?.count)) return null;
              return (
                <label key={key} className="flex min-h-11 items-center gap-3 py-2">
                  <input
                    className="h-4 w-4 shrink-0 accent-primary"
                    type="checkbox"
                    autoFocus={key === "temporary"}
                    aria-label={t(prefix + key)}
                    checked={selected(key)}
                    onChange={() => review({
                      olderThanDays,
                      categories: cleanupCategories.filter(item => item === key ? !selected(item) : selected(item)),
                    })}
                  />
                  <span className="min-w-0 flex-1">
                    {t(prefix + key)}
                    {info && info.protectedCount > 0 && (
                      <span className="ml-2 text-xs text-text-secondary">{t(prefix + "protected", { total: info.protectedCount })}</span>
                    )}
                    {(key === "temporary" || key === "expired") && (
                      <span className="mt-0.5 block text-xs leading-4 text-text-secondary">
                        {t(prefix + key + "Hint")}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-right text-xs tabular-nums text-text-secondary">
                    {info ? t(prefix + "quantity", { total: info.count, size: formatFileSize(info.bytes) }) : "—"}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {hasHistory && (
            <div className="flex items-center justify-between gap-2 border-t border-border py-2">
              <span className="text-xs text-text-secondary">{t(prefix + "range")}</span>
              <div className="w-44 shrink-0">
                <Select
                  compact
                  disabled={Boolean(retryToken)}
                  ariaLabel={t(prefix + "range")}
                  value={String(olderThanDays)}
                  options={days.map(value => ({ value: String(value), label: period(value) }))}
                  onChange={value => review({ categories, olderThanDays: Number(value) as Request["olderThanDays"] })}
                />
              </div>
            </div>
          )}
          <div className="mt-2 space-y-1 text-xs leading-5 text-text-secondary">
            <p>{t(prefix + "kept")}</p>
            {preview && preview.protectedCount > 0 && (
              <p>{t(prefix + "protectedReason", { total: preview.protectedCount })}</p>
            )}
            {preview && !preview.selectedCount && <p role="status">{t(prefix + (categories.length ? "empty" : "choose"))}</p>}
          </div>
        </>
      )}
    </ModalShell>
  );
}
