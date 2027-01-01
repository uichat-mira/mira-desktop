import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { ModalShell } from "@/shared/ui/Modal";
import Skeleton from "@/shared/ui/Skeleton";
import {
  getAtlasDocumentVersion,
  type AtlasDocumentVersionSummary,
} from "@/shared/api/atlas";
import { ApiError } from "@/shared/lib/request";

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export default function VersionsDialog({
  open,
  documentId,
  versions,
  currentVersion,
  currentContent,
  onClose,
}: {
  open: boolean;
  documentId: string;
  versions: AtlasDocumentVersionSummary[];
  currentVersion: number;
  currentContent: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [selectedVersion, setSelectedVersion] = useState(currentVersion);
  const [content, setContent] = useState(currentContent);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSelectedVersion(currentVersion);
    setContent(currentContent);
    setError("");
    setLoading(false);
  }, [currentContent, currentVersion, open]);

  const selectVersion = async (version: number) => {
    setSelectedVersion(version);
    setError("");
    if (version === currentVersion) {
      setContent(currentContent);
      return;
    }
    setLoading(true);
    try {
      const record = await getAtlasDocumentVersion(documentId, version);
      setContent(record.content);
    } catch (loadError) {
      setContent("");
      setError(
        loadError instanceof ApiError
          ? `${loadError.code ?? "ERROR"} · ${loadError.message}`
          : loadError instanceof Error
            ? loadError.message
            : t("atlas.library.versions.loadFailed"),
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <ModalShell
      open={open}
      title={t("atlas.library.versions.title")}
      width={820}
      onClose={onClose}
      footer={
        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>
            {t("atlas.common.close")}
          </Button>
        </div>
      }
    >
      <div className="grid min-h-[320px] grid-cols-1 gap-4 sm:grid-cols-[200px_minmax(0,1fr)]">
        <div className="min-h-0 space-y-1 overflow-y-auto border-border sm:border-r sm:pr-3">
          {versions.map((version) => {
            const current = version.version === currentVersion;
            return (
              <button
                key={version.version}
                type="button"
                onClick={() => void selectVersion(version.version)}
                aria-pressed={selectedVersion === version.version}
                className={`w-full rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
                  selectedVersion === version.version
                    ? "bg-surface-secondary text-text-primary"
                    : "text-text-secondary hover:bg-surface-secondary/60"
                }`}
              >
                <div className="font-medium">
                  v{version.version}
                  {current ? ` · ${t("atlas.library.versions.current")}` : ""}
                </div>
                <div className="mt-0.5 text-xs text-text-tertiary">
                  {version.chars} {t("atlas.library.versions.chars")}
                </div>
                <div className="text-xs text-text-tertiary">{formatDateTime(version.createdAt)}</div>
              </button>
            );
          })}
        </div>
        <div className="min-w-0">
          <p className="mb-2 text-xs text-text-tertiary">
            {t("atlas.library.versions.readOnly")}
          </p>
          {error ? (
            <p className="text-sm text-danger-text" role="alert">
              {error}
            </p>
          ) : loading ? (
            <Skeleton height={220} />
          ) : (
            <pre className="stable-scrollbar max-h-[52vh] overflow-auto whitespace-pre-wrap break-words rounded-ui-panel border border-border bg-surface-secondary p-3 text-sm leading-6 text-text-primary">
              {content}
            </pre>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
