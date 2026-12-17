import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Search, XCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import ExpandableSection from "@/shared/ui/ExpandableSection";
import { TextInput } from "@/shared/ui/Input";
import { ModalShell } from "@/shared/ui/Modal";
import Result from "@/shared/ui/Result";
import { Select } from "@/shared/ui/Select";
import Skeleton from "@/shared/ui/Skeleton";
import {
  readAtlas,
  searchAtlas,
  type AtlasCollection,
  type AtlasIndexStatus,
  type AtlasModelView,
  type AtlasReadResponse,
  type AtlasRetrievalView,
  type AtlasSearchResponse,
  type AtlasSearchResult,
  type AtlasSearchScope,
} from "@/shared/api/atlas";
import { ApiError } from "@/shared/lib/request";
import { AtlasPill } from "../components/AtlasPill";
import { indexMatchesModel, modelIsActive } from "../status";

type ScopeMode = "global" | "collections";

function formatMs(value: number) {
  return `${value.toFixed(1)} ms`;
}

function errorText(error: unknown, fallback: string) {
  if (error instanceof ApiError) return `${error.code ?? "ERROR"} · ${error.message}`;
  if (error instanceof Error) return error.message;
  return fallback;
}

export default function SearchPage({
  collections,
  indexStatus,
  model,
  retrieval,
  onOpenSettings,
  onClose,
}: {
  collections: AtlasCollection[];
  indexStatus: AtlasIndexStatus | null;
  model: AtlasModelView | null;
  retrieval: AtlasRetrievalView | null;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState("");
  const limitTouched = useRef(false);
  const [scopeMode, setScopeMode] = useState<ScopeMode>("global");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [response, setResponse] = useState<AtlasSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);
  const [notExecuted, setNotExecuted] = useState(true);
  const [hasSearched, setHasSearched] = useState(false);
  const [queryChanged, setQueryChanged] = useState(false);
  const [cancelledWait, setCancelledWait] = useState(false);
  const [scopeError, setScopeError] = useState("");
  const requestSeq = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);

  const [sourceOpen, setSourceOpen] = useState(false);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceData, setSourceData] = useState<AtlasReadResponse | null>(null);
  const [sourceResult, setSourceResult] = useState<AtlasSearchResult | null>(null);
  const [sourceError, setSourceError] = useState("");
  const sourceSeq = useRef(0);

  const activeCollections = useMemo(
    () => collections.filter((collection) => collection.status === "active"),
    [collections],
  );
  const collectionMap = useMemo(
    () => new Map(collections.map((collection) => [collection.id, collection])),
    [collections],
  );
  const unavailableSelected = selectedIds.filter(
    (id) => !activeCollections.some((collection) => collection.id === id),
  );
  const modelActive = modelIsActive(model);
  const indexCompatible = indexMatchesModel(indexStatus, model);
  const retrievalMode = retrieval?.policy.mode ?? "hybrid";
  const needsModel = retrievalMode !== "lexical";
  const preflight = needsModel && !modelActive
    ? t("atlas.search.preflight.noModel")
    : scopeMode === "collections" && selectedIds.length === 0
      ? t("atlas.search.preflight.noScope")
      : unavailableSelected.length > 0
        ? t("atlas.search.preflight.invalidScope")
        : "";
  const canSearch = query.trim().length > 0 && !preflight;

  useEffect(() => {
    const defaultLimit = retrieval?.policy.defaultLimit;
    if (defaultLimit === undefined || limitTouched.current) return;
    setLimit(String(defaultLimit));
  }, [retrieval?.policy.defaultLimit]);

  const abortActive = useCallback(() => {
    requestSeq.current += 1;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setLoading(false);
  }, []);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      controllerRef.current?.abort();
      sourceSeq.current += 1;
    },
    [],
  );

  const resetToNotExecuted = (editedQuery = false) => {
    abortActive();
    setResponse(null);
    setError(null);
    setCancelledWait(false);
    setNotExecuted(true);
    setQueryChanged(editedQuery && hasSearched);
  };

  const sourceRevision = JSON.stringify([
    indexStatus?.corpusVersion,
    indexStatus?.activeGeneration?.id,
    model?.providerFingerprint,
    modelActive,
    retrieval?.policy,
  ]);
  const previousRevision = useRef(sourceRevision);
  useEffect(() => {
    if (previousRevision.current === sourceRevision) return;
    previousRevision.current = sourceRevision;
    abortActive();
    setResponse(null);
    setError(null);
    setNotExecuted(true);
    sourceSeq.current += 1;
    setSourceData(null);
    setSourceLoading(false);
    if (sourceOpen) setSourceError(t("atlas.search.source.changed"));
  }, [sourceRevision, abortActive, sourceOpen, t]);

  const handleQueryChange = (value: string) => {
    setQuery(value);
    if (response || error || loading) resetToNotExecuted(true);
  };

  const toggleCollection = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
    setScopeError("");
    if (response || error || loading) resetToNotExecuted(false);
  };

  const changeScopeMode = (mode: ScopeMode) => {
    setScopeMode(mode);
    setScopeError("");
    if (response || error || loading) resetToNotExecuted(false);
  };

  const submit = useCallback(async () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    if (preflight) {
      setScopeError(preflight);
      return;
    }
    setScopeError("");
    abortActive();
    const sequence = requestSeq.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    setResponse(null);
    setNotExecuted(false);
    setHasSearched(true);
    setQueryChanged(false);
    setCancelledWait(false);
    const scope: AtlasSearchScope | undefined =
      scopeMode === "collections"
        ? { type: "collections", ids: selectedIds }
        : { type: "global" };
    try {
      const result = await searchAtlas(
        {
          query: trimmed,
          scope,
          ...(limitTouched.current && limit ? { limit: Number(limit) } : {}),
        },
        { signal: controller.signal },
      );
      if (requestSeq.current !== sequence || controller.signal.aborted) return;
      setResponse(result);
    } catch (searchError) {
      if (requestSeq.current !== sequence || controller.signal.aborted) return;
      setError({
        code: searchError instanceof ApiError ? String(searchError.code ?? "") : undefined,
        message: errorText(searchError, t("atlas.search.failed")),
      });
    } finally {
      if (requestSeq.current === sequence) {
        setLoading(false);
        controllerRef.current = null;
      }
    }
  }, [abortActive, limit, preflight, query, scopeMode, selectedIds, t]);

  const cancelWait = () => {
    abortActive();
    setResponse(null);
    setError(null);
    setNotExecuted(true);
    setCancelledWait(true);
  };

  const openSource = async (result: AtlasSearchResult) => {
    sourceSeq.current += 1;
    const sequence = sourceSeq.current;
    setSourceOpen(true);
    setSourceResult(result);
    setSourceData(null);
    setSourceError("");
    setSourceLoading(true);
    try {
      const read = await readAtlas({
        documentId: result.documentId,
        chunkId: result.chunkId,
        documentVersion: result.documentVersion,
        maxChars: 12_000,
      });
      if (sourceSeq.current !== sequence) return;
      setSourceData(read);
    } catch (readError) {
      if (sourceSeq.current !== sequence) return;
      if (readError instanceof ApiError && (readError.code === "SOURCE_CHANGED" || readError.code === "NOT_FOUND")) {
        setSourceData(null);
        setResponse(null);
        setNotExecuted(true);
        setSourceError(
          t(
            readError.code === "SOURCE_CHANGED"
              ? "atlas.search.source.changed"
              : "atlas.search.source.notFound",
          ),
        );
      } else {
        setSourceData(null);
        setSourceError(errorText(readError, t("atlas.search.source.failed")));
      }
    } finally {
      if (sourceSeq.current === sequence) setSourceLoading(false);
    }
  };

  const closeSource = () => {
    sourceSeq.current += 1;
    setSourceOpen(false);
    setSourceLoading(false);
    setSourceData(null);
    setSourceResult(null);
    setSourceError("");
  };

  const continueSource = async () => {
    if (!sourceData || sourceData.nextOffset === null) return;
    sourceSeq.current += 1;
    const sequence = sourceSeq.current;
    setSourceLoading(true);
    try {
      const next = await readAtlas({
        documentId: sourceData.document.id,
        documentVersion: sourceData.document.contentVersion,
        ...(sourceData.chunk ? { chunkId: sourceData.chunk.id, maxChars: 12_000 } : { startOffset: sourceData.nextOffset }),
      });
      if (sourceSeq.current !== sequence) return;
      if (next.document.contentVersion !== sourceData.document.contentVersion) {
        setSourceData(null);
        setSourceError(t("atlas.search.source.changed"));
        return;
      }
      setSourceData((current) => {
        if (!current || current.chunk) return next;
        if (current.range.endOffset !== next.range.startOffset) return next;
        const base = current.content ?? "";
        return {
          ...next,
          content: `${base}${next.content ?? ""}`,
          range: {
            startOffset: current.range.startOffset,
            endOffset: next.range.endOffset,
          },
          chunk: null,
        };
      });
    } catch (error) {
      if (sourceSeq.current !== sequence) return;
      if (error instanceof ApiError && (error.code === "SOURCE_CHANGED" || error.code === "NOT_FOUND")) {
        setSourceData(null);
        setResponse(null);
        setNotExecuted(true);
        setSourceError(t(error.code === "SOURCE_CHANGED" ? "atlas.search.source.changed" : "atlas.search.source.notFound"));
      } else {
        setSourceError(errorText(error, t("atlas.search.source.failed")));
      }
    } finally {
      if (sourceSeq.current === sequence) setSourceLoading(false);
    }
  };

  const sourceText = sourceData
    ? sourceData.content ?? sourceData.chunk?.text ?? ""
    : "";

  return (
    <>
      <ModalShell
        open
        title={t("atlas.search.title")}
        width={1120}
        height="min(760px, calc(100vh - 3rem))"
        maxHeight="calc(100vh - 3rem)"
        maskClosable={false}
        enableEscapeClose={!sourceOpen}
        footer={null}
        onClose={onClose}
      >
        <div className="space-y-4">
        {needsModel && !modelActive ? (
          <Alert
            variant="warning"
            title={t("atlas.search.noModelTitle")}
            action={
              <Button size="xs" variant="outline" onClick={onOpenSettings}>
                {t("atlas.search.openSettings")}
              </Button>
            }
          >
            {t("atlas.search.noModelDescription")}
          </Alert>
        ) : null}
        {!indexStatus?.activeGeneration ? (
          <Alert variant="warning" title={t("atlas.search.indexNotReadyTitle")}>
            {t("atlas.search.indexNotReadyDescription")}
          </Alert>
        ) : null}
        {needsModel && modelActive && indexStatus?.activeGeneration && !indexCompatible ? (
          <Alert variant="danger" title={t("atlas.search.fingerprintMismatchTitle")}>
            {t("atlas.search.fingerprintMismatchDescription")}
          </Alert>
        ) : null}

        <div className="space-y-3 rounded-ui-panel border border-border bg-surface-primary p-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <TextInput
                label={t("atlas.search.queryLabel")}
                value={query}
                onChange={handleQueryChange}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submit();
                  }
                }}
                placeholder={t("atlas.search.queryPlaceholder")}
                autoFocus
              />
            </div>
            <div className="w-[120px] shrink-0">
              <Select
                label={t("atlas.search.limit")}
                value={limit}
                onChange={(value) => {
                  limitTouched.current = true;
                  setLimit(value);
                  if (response || error || loading) resetToNotExecuted(false);
                }}
                options={Array.from({ length: 20 }, (_, index) => ({
                  value: String(index + 1),
                  label: String(index + 1),
                }))}
              />
            </div>
            <Button
              variant="primary"
              className="sm:mb-0"
              onClick={() => void submit()}
              disabled={!canSearch || loading}
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              {t("atlas.search.submit")}
            </Button>
            {loading ? (
              <Button variant="outline" onClick={cancelWait}>
                <XCircle className="h-4 w-4" aria-hidden="true" />
                {t("atlas.search.cancelWait")}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-medium text-text-secondary">
              {t("atlas.search.scope_label")}
            </span>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-sm text-text-secondary">
                <input
                  type="radio"
                  name="atlas-search-scope"
                  checked={scopeMode === "global"}
                  onChange={() => changeScopeMode("global")}
                />
                {t("atlas.search.scope.global")}
              </label>
              <label className="inline-flex items-center gap-1.5 text-sm text-text-secondary">
                <input
                  type="radio"
                  name="atlas-search-scope"
                  checked={scopeMode === "collections"}
                  onChange={() => changeScopeMode("collections")}
                />
                {t("atlas.search.scope.collections")}
              </label>
            </div>
          </div>

          {scopeMode === "collections" ? (
            <div className="space-y-2 rounded-ui-control border border-border bg-surface-secondary p-2.5">
              {collections.length === 0 ? (
                <p className="text-xs text-text-tertiary">{t("atlas.search.scope.empty")}</p>
              ) : (
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {collections.map((collection) => {
                    const disabled = collection.status !== "active";
                    return (
                      <label
                        key={collection.id}
                        className={`flex items-center gap-2 text-sm ${
                          disabled ? "text-text-tertiary" : "text-text-secondary"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(collection.id)}
                          disabled={disabled}
                          onChange={() => toggleCollection(collection.id)}
                        />
                        <span className="min-w-0 flex-1 truncate">{collection.name}</span>
                        {disabled ? (
                          <span className="text-[11px]">{t("atlas.search.scope.unavailable")}</span>
                        ) : (
                          <span className="text-[11px] tabular-nums text-text-tertiary">
                            {collection.activeDocuments}
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
              {selectedIds.length === 0 ? (
                <p className="text-xs text-warning-text">{t("atlas.search.scope.required")}</p>
              ) : null}
              {unavailableSelected.length > 0 ? (
                <p className="text-xs text-danger-text">
                  {t("atlas.search.scope.staleSelection")}
                </p>
              ) : null}
            </div>
          ) : null}
          {scopeError ? (
            <p className="text-sm text-danger-text" role="alert">
              {scopeError}
            </p>
          ) : null}
        </div>

        {cancelledWait ? (
          <Alert variant="info" title={t("atlas.search.cancelledTitle")}>
            {t("atlas.search.cancelledDescription")}
          </Alert>
        ) : null}

        {error ? (
          <Alert
            variant="danger"
            title={t("atlas.search.failed")}
            action={
              <Button size="xs" variant="outline" onClick={() => void submit()}>
                {t("atlas.common.retry")}
              </Button>
            }
          >
            {error.message}
          </Alert>
        ) : null}

        {loading ? <Skeleton height={180} /> : null}

        {!loading && !error && notExecuted ? (
          <Result
            type="empty"
            size="sm"
            title={queryChanged ? t("atlas.search.queryChangedTitle") : t("atlas.search.notExecutedTitle")}
            description={
              queryChanged
                ? t("atlas.search.queryChangedDescription")
                : t("atlas.search.notExecutedDescription")
            }
          />
        ) : null}

        {response ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <div className="text-sm text-text-secondary">
                {t("atlas.search.resultCount", { count: response.results.length })}
              </div>
              <div className="flex items-center gap-2 text-xs text-text-tertiary">
                <span>{t("atlas.search.actualOrder")}</span>
                {response.meta.index.stale ? (
                  <AtlasPill tone="warning">{t("atlas.search.staleIndex")}</AtlasPill>
                ) : null}
              </div>
            </div>

            {response.results.length === 0 ? (
              <Result
                type="empty"
                size="sm"
                title={t("atlas.search.noResultsTitle")}
                description={t("atlas.search.noResultsDescription")}
              />
            ) : (
              <ol className="space-y-2">
                {response.results.map((result, index) => (
                  <li
                    key={result.chunkId}
                    className="rounded-ui-panel border border-border bg-surface-primary p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs tabular-nums text-text-tertiary">
                            {index + 1}
                          </span>
                          <button
                            type="button"
                            className="break-words text-left font-medium text-text-primary hover:text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                            onClick={() => void openSource(result)}
                          >
                            {result.documentTitle}
                          </button>
                          <span className="text-xs text-text-tertiary">
                            {result.collectionName}
                          </span>
                          <span className="text-xs text-text-tertiary">
                            v{result.documentVersion}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-text-tertiary">
                          {t("atlas.search.offsets", {
                            start: result.startOffset,
                            end: result.endOffset,
                          })}
                          {result.truncated ? ` · ${t("atlas.search.snippetTruncated")}` : ""}
                        </p>
                      </div>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => void openSource(result)}
                      >
                        {t("atlas.search.viewSource")}
                      </Button>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-text-primary">
                      {result.text}
                    </p>
                    <ExpandableSection
                      className="mt-2"
                      collapsedLabel={t("atlas.search.technicalDetails")}
                      expandedLabel={t("atlas.common.collapse")}
                      contentClassName="pt-2"
                    >
                      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs text-text-secondary sm:grid-cols-2">
                        <div className="flex justify-between gap-2">
                          <dt>{t("atlas.search.chunkId")}</dt>
                          <dd className="break-all text-right font-mono">{result.chunkId}</dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt>{t("atlas.search.score")}</dt>
                          <dd className="tabular-nums">{result.score.toFixed(6)}</dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt>{t("atlas.search.lexicalRank")}</dt>
                          <dd className="tabular-nums">{result.ranks.lexical ?? "—"}</dd>
                        </div>
                        <div className="flex justify-between gap-2">
                          <dt>{t("atlas.search.vectorRank")}</dt>
                          <dd className="tabular-nums">{result.ranks.vector ?? "—"}</dd>
                        </div>
                      </dl>
                    </ExpandableSection>
                  </li>
                ))}
              </ol>
            )}

            <ExpandableSection
              collapsedLabel={t("atlas.search.searchDetails")}
              expandedLabel={t("atlas.common.collapse")}
              contentClassName="pt-2"
            >
              <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-text-secondary sm:grid-cols-2">
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.query")}</dt>
                  <dd className="break-all text-right">{response.meta.query}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.scope")}</dt>
                  <dd className="text-right">
                    {response.meta.resolvedScope.type === "global"
                      ? t("atlas.search.details.globalScope")
                      : response.meta.resolvedScope.collectionIds
                          .map((id) => collectionMap.get(id)?.name ?? id)
                          .join(", ")}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.mode")}</dt>
                  <dd className="text-right">{t(`atlas.search.modes.${response.meta.mode}`)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.fusion")}</dt>
                  <dd className="text-right">
                    {response.meta.fusion.method.toUpperCase()} · k=
                    {response.meta.fusion.rrfK} · weights{" "}
                    {response.meta.fusion.weights.lexical}/{response.meta.fusion.weights.vector} · candidates=
                    {response.meta.fusion.candidateLimit}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.limitSource")}</dt>
                  <dd className="text-right">
                    {t(
                      response.meta.limitSource === "caller"
                        ? "atlas.search.details.limitCaller"
                        : "atlas.search.details.limitSetting",
                      { limit: response.meta.limit },
                    )}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.rerank")}</dt>
                  <dd className="text-right">{t("atlas.search.details.rerankNotConfigured")}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.indexModel")}</dt>
                  <dd className="break-all text-right">{response.meta.index.model}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.generation")}</dt>
                  <dd className="break-all text-right font-mono">
                    {response.meta.index.generationId}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.fingerprint")}</dt>
                  <dd className="break-all text-right font-mono">{response.meta.index.fingerprint}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.embedding")}</dt>
                  <dd className="text-right">
                    {t("atlas.search.details.embeddingValues", {
                      requests: response.meta.embedding.providerRequests,
                      texts: response.meta.embedding.textsSent,
                      cache: response.meta.embedding.cacheHits,
                    })}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>{t("atlas.search.details.generationCalls")}</dt>
                  <dd className="tabular-nums text-right">{response.meta.generation.calls}</dd>
                </div>
                <div className="flex justify-between gap-3 sm:col-span-2">
                  <dt>{t("atlas.search.details.timings")}</dt>
                  <dd className="text-right">
                    {t("atlas.search.details.timingValues", {
                      embedding: formatMs(response.meta.timings.embeddingMs),
                      lexical: formatMs(response.meta.timings.lexicalMs),
                      vector: formatMs(response.meta.timings.vectorMs),
                      total: formatMs(response.meta.timings.totalMs),
                    })}
                  </dd>
                </div>
              </dl>
            </ExpandableSection>
          </div>
        ) : null}
        </div>
      </ModalShell>

      <ModalShell
        open={sourceOpen}
        title={
          sourceResult
            ? t("atlas.search.source.title", { title: sourceResult.documentTitle })
            : t("atlas.search.source.titleFallback")
        }
        width={780}
        onClose={closeSource}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button variant="secondary" onClick={closeSource}>
              {t("atlas.search.source.back")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {sourceResult ? (
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-tertiary">
              <span>{sourceResult.collectionName}</span>
              <span>
                {t("atlas.search.source.version", {
                  version: sourceResult.documentVersion,
                })}
              </span>
              <span>
                {t("atlas.search.offsets", {
                  start: sourceResult.startOffset,
                  end: sourceResult.endOffset,
                })}
              </span>
              {response ? <span>{t("atlas.search.source.query", { query: response.meta.query })}</span> : null}
            </div>
          ) : null}
          {sourceLoading ? <Skeleton height={180} /> : null}
          {sourceError ? (
            <Alert
              variant="danger"
              title={t("atlas.search.source.errorTitle")}
              action={
                sourceError === t("atlas.search.source.changed") ||
                sourceError === t("atlas.search.source.notFound") ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      closeSource();
                      void submit();
                    }}
                  >
                    {t("atlas.search.source.searchAgain")}
                  </Button>
                ) : null
              }
            >
              {sourceError}
            </Alert>
          ) : null}
          {sourceData && !sourceLoading ? (
            <>
              <pre className="stable-scrollbar max-h-[50vh] overflow-auto whitespace-pre-wrap break-words rounded-ui-panel border border-border bg-surface-secondary p-3 text-sm leading-7 text-text-primary">
                {sourceText}
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-tertiary">
                <span>
                  {t("atlas.search.source.range", {
                    start: sourceData.range.startOffset,
                    end: sourceData.range.endOffset,
                  })}
                </span>
                {sourceData.nextOffset !== null ? (
                  <Button size="xs" variant="outline" onClick={() => void continueSource()}>
                    {t("atlas.search.source.continue")}
                  </Button>
                ) : (
                  <span>{t("atlas.search.source.complete")}</span>
                )}
              </div>
            </>
          ) : null}
        </div>
      </ModalShell>
    </>
  );
}
