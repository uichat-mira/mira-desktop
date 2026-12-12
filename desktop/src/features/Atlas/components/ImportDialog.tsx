import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, CheckCircle2, FileText, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import IconButton from "@/shared/ui/IconButton";
import { FileUploadDropzone } from "@/shared/ui/FileUploadDropzone";
import { ModalShell } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import {
  importAtlasDocuments,
  type AtlasCollection,
  type AtlasImportItem,
  type AtlasImportItemResult,
} from "@/shared/api/atlas";
import { ApiError } from "@/shared/lib/request";
import {
  ATLAS_DOCUMENT_LIMITS,
  ATLAS_SUPPORTED_EXTENSIONS,
} from "../limits";

interface CandidateFile {
  id: string;
  fileName: string;
  content: string;
  preError?: string;
  result?: AtlasImportItemResult;
}

function isSupportedFileName(fileName: string) {
  const lower = fileName.toLowerCase();
  return ATLAS_SUPPORTED_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

export default function ImportDialog({
  open,
  collections,
  defaultCollectionId,
  modelActive,
  onClose,
  onImported,
}: {
  open: boolean;
  collections: AtlasCollection[];
  defaultCollectionId: string;
  modelActive: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const counter = useRef(0);
  const activeCollections = useMemo(
    () => collections.filter((collection) => collection.status === "active"),
    [collections],
  );
  const [candidates, setCandidates] = useState<CandidateFile[]>([]);
  const [collectionId, setCollectionId] = useState(defaultCollectionId);
  const [batchError, setBatchError] = useState("");
  const [importing, setImporting] = useState(false);

  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    setCandidates([]);
    setBatchError("");
    setImporting(false);
    setCollectionId(
      activeCollections.some((collection) => collection.id === defaultCollectionId)
        ? defaultCollectionId
        : activeCollections.find((collection) => collection.isSystem)?.id ??
                "",
    );
  }, [activeCollections, defaultCollectionId, open]);

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const remaining = ATLAS_DOCUMENT_LIMITS.maxBatchItems - candidates.length;
    if (remaining <= 0) {
      setBatchError(t("atlas.library.import.batchLimit", { count: ATLAS_DOCUMENT_LIMITS.maxBatchItems }));
      return;
    }
    const selected = Array.from(fileList).slice(0, remaining);
    if (fileList.length > remaining) {
      setBatchError(t("atlas.library.import.batchLimit", { count: ATLAS_DOCUMENT_LIMITS.maxBatchItems }));
    } else {
      setBatchError("");
    }

    const nextCandidates: CandidateFile[] = [];
    const encoder = new TextEncoder();
    let totalBytes = candidates.reduce(
      (sum, candidate) => sum + encoder.encode(candidate.content).length,
      0,
    );
    for (const file of selected) {
      const id = `candidate-${++counter.current}`;
      if (!isSupportedFileName(file.name)) {
        nextCandidates.push({
          id,
          fileName: file.name,
          content: "",
          preError: t("atlas.library.import.unsupported", {
            formats: ATLAS_SUPPORTED_EXTENSIONS.join(" / "),
          }),
        });
        continue;
      }
      if (file.name.length > ATLAS_DOCUMENT_LIMITS.maxFileNameChars) {
        nextCandidates.push({
          id,
          fileName: file.name,
          content: "",
          preError: t("atlas.library.import.fileNameTooLong", {
            count: ATLAS_DOCUMENT_LIMITS.maxFileNameChars,
          }),
        });
        continue;
      }
      if (file.size > ATLAS_DOCUMENT_LIMITS.maxContentBytes) {
        nextCandidates.push({
          id,
          fileName: file.name,
          content: "",
          preError: t("atlas.library.import.fileTooLarge", {
            size: Math.round(ATLAS_DOCUMENT_LIMITS.maxContentBytes / (1024 * 1024)),
          }),
        });
        continue;
      }
      try {
        const buffer = await file.arrayBuffer();
        let content: string;
        try {
          content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        } catch {
          nextCandidates.push({
            id,
            fileName: file.name,
            content: "",
            preError: t("atlas.library.import.decodeFailed"),
          });
          continue;
        }
        if (totalBytes + buffer.byteLength > ATLAS_DOCUMENT_LIMITS.maxRequestBytes) {
          nextCandidates.push({
            id,
            fileName: file.name,
            content: "",
            preError: t("atlas.library.import.requestTooLarge", {
              size: Math.round(ATLAS_DOCUMENT_LIMITS.maxRequestBytes / (1024 * 1024)),
            }),
          });
          continue;
        }
        if (content.length > ATLAS_DOCUMENT_LIMITS.maxContentChars) {
          nextCandidates.push({
            id,
            fileName: file.name,
            content: "",
            preError: t("atlas.library.import.contentTooLong", {
              count: ATLAS_DOCUMENT_LIMITS.maxContentChars,
            }),
          });
          continue;
        }
        totalBytes += buffer.byteLength;
        nextCandidates.push({ id, fileName: file.name, content });
      } catch {
        nextCandidates.push({
          id,
          fileName: file.name,
          content: "",
          preError: t("atlas.library.import.readFailed"),
        });
      }
    }
    setCandidates((current) => [...current, ...nextCandidates]);
  };

  const submit = async (targets: CandidateFile[]) => {
    if (!activeCollections.some(collection => collection.id === collectionId)) {
      setBatchError(t("atlas.library.collection.unavailableTarget"));
      return;
    }
    const importable = targets.filter((candidate) => !candidate.preError);
    if (importable.length === 0) return;
    setImporting(true);
    setBatchError("");
    try {
      const items: AtlasImportItem[] = importable.map((candidate) => ({
        origin: "upload",
        fileName: candidate.fileName,
        content: candidate.content,
        ...(collectionId ? { collectionId } : {}),
      }));
      const response = await importAtlasDocuments(items);
      setCandidates((current) =>
        current.map((candidate) => {
          const index = importable.findIndex((item) => item.id === candidate.id);
          return index >= 0 ? { ...candidate, result: response.results[index] } : candidate;
        }),
      );
      onImported();
    } catch (error) {
      setBatchError(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : t("atlas.library.import.importFailed"),
      );
    } finally {
      setImporting(false);
    }
  };

  const failed = candidates.filter((candidate) => candidate.result && !candidate.result.ok);
  const pending = candidates.filter((candidate) => !candidate.preError && !candidate.result);
  const hasResults = candidates.some((candidate) => candidate.result);

  return (
    <ModalShell
      open={open}
      title={t("atlas.library.import.title")}
      width={720}
      onClose={onClose}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={importing}>
            {t("atlas.common.close")}
          </Button>
          {failed.length > 0 ? (
            <Button
              variant="outline"
              onClick={() => void submit(failed)}
              disabled={importing}
            >
              {t("atlas.library.import.retryFailed", { count: failed.length })}
            </Button>
          ) : null}
          {pending.length > 0 ? (
            <Button
              variant="primary"
              onClick={() => void submit(pending)}
              disabled={importing}
            >
              {importing
                ? t("atlas.library.import.importing")
                : hasResults
                  ? t("atlas.library.import.importMore")
                  : t("atlas.library.import.submit")}
            </Button>
          ) : null}
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-xs leading-5 text-text-tertiary">
          {modelActive
            ? t("atlas.library.import.modelHint")
            : t("atlas.library.import.noModelHint")}
        </p>
        <Select
          label={t("atlas.library.import.collection")}
          value={collectionId}
          onChange={setCollectionId}
          options={activeCollections.map((collection) => ({
            value: collection.id,
            label: collection.name,
          }))}
        />
        <FileUploadDropzone
          accept=".md,.markdown,.txt,text/markdown,text/plain"
          helperText={t("atlas.library.import.dropzoneHint")}
          onSelectFiles={(files) => void addFiles(files)}
          disabled={importing}
        />
        {batchError ? (
          <p className="text-sm text-danger-text" role="alert">
            {batchError}
          </p>
        ) : null}
        {candidates.length === 0 ? (
          <p className="rounded-ui-panel border border-dashed border-border px-3 py-6 text-center text-sm text-text-tertiary">
            {t("atlas.library.import.empty")}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-ui-panel border border-border">
            {candidates.map((candidate) => {
              const result = candidate.result;
              const isError = Boolean(candidate.preError || (result && !result.ok));
              return (
                <li key={candidate.id} className="flex items-start gap-3 px-3 py-2.5">
                  <span className="mt-0.5 shrink-0 text-icon-tertiary">
                    {isError ? (
                      <AlertCircle className="h-4 w-4 text-danger" aria-hidden="true" />
                    ) : result?.ok ? (
                      <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                    ) : (
                      <FileText className="h-4 w-4" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="break-all text-sm text-text-primary">{candidate.fileName}</div>
                    {candidate.preError ? (
                      <div className="mt-0.5 text-xs leading-5 text-danger-text">{candidate.preError}</div>
                    ) : null}
                    {result?.ok ? (
                      <div className="mt-0.5 text-xs leading-5 text-text-secondary">
                        {result.job
                          ? t("atlas.library.import.savedQueued")
                          : t("atlas.library.import.savedNoIndex")}
                      </div>
                    ) : null}
                    {result && !result.ok ? (
                      <div className="mt-0.5 text-xs leading-5 text-danger-text">
                        {result.error?.code} · {result.error?.message}
                      </div>
                    ) : null}
                  </div>
                  <IconButton
                    ariaLabel={t("atlas.library.import.removeFile", { name: candidate.fileName })}
                    className="h-7 w-7"
                    onClick={() =>
                      setCandidates((current) =>
                        current.filter((item) => item.id !== candidate.id),
                      )
                    }
                    disabled={importing}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </ModalShell>
  );
}
