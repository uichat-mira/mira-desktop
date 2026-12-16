import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import {
  ArrowLeft,
  Ellipsis,
  FilePlus2,
  Folder,
  LibraryBig,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
  Ban,
  Play,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { FileIcon } from "@/shared/ui/FileIcon";
import IconButton from "@/shared/ui/IconButton";
import { TextArea, TextInput } from "@/shared/ui/Input";
import Result from "@/shared/ui/Result";
import { TableVirtuoso, type TableComponents } from "react-virtuoso";
import { Select } from "@/shared/ui/Select";
import Skeleton from "@/shared/ui/Skeleton";
import {
  deleteAtlasCollection,
  deleteAtlasDocument,
  editAtlasDocument,
  getAtlasDocument,
  setAtlasCollectionEnabled,
  setAtlasDocumentEnabled,
  type AtlasCollection,
  type AtlasDocumentDetail,
  type AtlasDocumentIndexStatus,
  type AtlasDocumentSummary,
  type AtlasIndexStatus,
  type AtlasModelView,
} from "@/shared/api/atlas";
import { ApiError } from "@/shared/lib/request";
import { AtlasConfirmDialog } from "../components/AtlasConfirmDialog";
import { AtlasPill, type AtlasPillTone } from "../components/AtlasPill";
import CollectionEditorModal from "../components/CollectionEditorModal";
import ComposeDialog from "../components/ComposeDialog";
import ImportDialog from "../components/ImportDialog";
import VersionsDialog from "../components/VersionsDialog";
import {
  documentDisplayStatus,
  modelIsActive,
  type DocumentDisplayStatus,
} from "../status";
import { useAtlasDocumentPages, type AtlasDocumentQuery } from "../useDocumentPages";

type CollectionSelection = "all" | string;
type IndexFilter = "all" | AtlasDocumentIndexStatus;

type ConfirmState =
  | { kind: "delete-document"; document: AtlasDocumentSummary }
  | { kind: "disable-document"; document: AtlasDocumentSummary }
  | { kind: "enable-document"; document: AtlasDocumentSummary }
  | { kind: "delete-collection"; collection: AtlasCollection }
  | { kind: "disable-collection"; collection: AtlasCollection }
  | { kind: "enable-collection"; collection: AtlasCollection };

interface DraftState {
  title: string;
  content: string;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function formatStatusTone(status: DocumentDisplayStatus): AtlasPillTone {
  if (status === "retrievable") return "success";
  if (status === "excluded") return "neutral";
  if (status === "updateFailed") return "danger";
  return "warning";
}

function mediaLabel(mediaType: string, title: string) {
  if (mediaType === "text/markdown") return "Markdown";
  if (mediaType === "text/plain") return title.toLowerCase().endsWith(".txt") ? "TXT" : "Plain text";
  return mediaType;
}

function fileExtension(document: AtlasDocumentSummary) {
  if (document.mediaType === "text/markdown") return "MD";
  return "TXT";
}

const DocumentTableHead = forwardRef<HTMLTableSectionElement, ComponentProps<"thead">>(
  function DocumentTableHead({ children, style, className, ...rest }, ref) {
    return (
      <thead
        ref={ref}
        style={style}
        className={`bg-surface-secondary ${className ?? ""}`}
        {...rest}
      >
        {children}
      </thead>
    );
  },
);

const DocumentTableBody = forwardRef<HTMLTableSectionElement, ComponentProps<"tbody">>(
  function DocumentTableBody({ children, ...rest }, ref) {
    return (
      <tbody ref={ref} {...rest}>
        {children}
      </tbody>
    );
  },
);

const documentTableComponents: TableComponents<AtlasDocumentSummary> = {
  Table: ({ children, style }) => (
    <table
      style={{ ...style, width: "100%", minWidth: 720, tableLayout: "fixed", borderCollapse: "collapse" }}
      className="text-left text-xs"
    >
      {children}
    </table>
  ),
  TableHead: DocumentTableHead,
  TableRow: ({ children, style, item, context: _context, ...rest }) => (
    <tr
      {...rest}
      style={style}
      data-atlas-document-row={item.id}
      className="group border-b border-border/70 transition-colors duration-150 last:border-b-0 hover:bg-surface-secondary/40"
    >
      {children}
    </tr>
  ),
  TableBody: DocumentTableBody,
};

export default function LibraryPage({
  collections,
  indexStatus,
  model,
  loading,
  onRefreshOverview,
  onEditingChange,
}: {
  collections: AtlasCollection[];
  indexStatus: AtlasIndexStatus | null;
  model: AtlasModelView | null;
  loading: boolean;
  onRefreshOverview: () => Promise<void>;
  onEditingChange: (dirty: boolean) => void;
}) {
  const { t } = useTranslation();
  const [selectedCollectionId, setSelectedCollectionId] = useState<CollectionSelection>("all");
  const [keyword, setKeyword] = useState("");
  const [debouncedKeyword, setDebouncedKeyword] = useState("");
  const [indexFilter, setIndexFilter] = useState<IndexFilter>("all");
  const [detail, setDetail] = useState<AtlasDocumentDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [draftError, setDraftError] = useState("");
  const [saving, setSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<null | (() => void)>(null);
  const [collectionEditor, setCollectionEditor] = useState<{
    open: boolean;
    collection: AtlasCollection | null;
  }>({ open: false, collection: null });
  const [composeOpen, setComposeOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [actionError, setActionError] = useState("");

  const detailSequence = useRef(0);
  const selectedCollection =
    selectedCollectionId === "all"
      ? undefined
      : collections.find((collection) => collection.id === selectedCollectionId);
  const uncategorized = collections.find((collection) => collection.isSystem);
  const activeCollections = collections.filter((collection) => collection.status === "active");
  const collectionMap = useMemo(
    () => new Map(collections.map((collection) => [collection.id, collection])),
    [collections],
  );
  const totalDocuments = collections.reduce(
    (sum, collection) => sum + collection.activeDocuments + collection.disabledDocuments,
    0,
  );
  const dirty = Boolean(
    draft &&
      detail &&
      (draft.title !== detail.document.title || draft.content !== detail.document.content),
  );

  useEffect(() => {
    onEditingChange(dirty);
  }, [dirty, onEditingChange]);

  useEffect(() => {
    if (!dirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty]);

  useEffect(
    () => () => {
      onEditingChange(false);
    },
    [onEditingChange],
  );

  useEffect(() => {
    if (
      selectedCollectionId !== "all" &&
      !collections.some((collection) => collection.id === selectedCollectionId)
    ) {
      setSelectedCollectionId("all");
    }
  }, [collections, selectedCollectionId]);

  useEffect(() => {
    const trimmed = keyword.trim();
    if (trimmed === debouncedKeyword) return;
    const timer = window.setTimeout(() => setDebouncedKeyword(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [debouncedKeyword, keyword]);

  const documentQuery = useMemo<AtlasDocumentQuery>(() => ({
    ...(selectedCollectionId === "all" ? {} : { collectionId: selectedCollectionId }),
    ...(debouncedKeyword ? { q: debouncedKeyword } : {}),
    ...(indexFilter === "all" ? {} : { indexStatus: indexFilter }),
  }), [debouncedKeyword, indexFilter, selectedCollectionId]);
  const {
    documents,
    loading: documentsLoading,
    loadingMore,
    error: documentsError,
    loadMoreError,
    hasMore,
    reload: reloadDocuments,
    loadMore,
    retryFirst,
    retryMore,
  } = useAtlasDocumentPages(documentQuery, t("atlas.library.loadFailed"));

  const corpusVersion = indexStatus?.corpusVersion;
  const generationId = indexStatus?.activeGeneration?.id;
  const listRevision = useRef({ corpusVersion, generationId });
  useEffect(() => {
    const before = listRevision.current;
    listRevision.current = { corpusVersion, generationId };
    if (before.corpusVersion !== corpusVersion || before.generationId !== generationId) {
      void reloadDocuments(true);
    }
  }, [corpusVersion, generationId, reloadDocuments]);

  const loadDetail = useCallback(
    async (id: string, edit = false) => {
      const sequence = ++detailSequence.current;
      setDetailLoading(true);
      setDetailError("");
      try {
        const next = await getAtlasDocument(id);
        if (sequence !== detailSequence.current) return;
        setDetail(next);
        setDraft(edit ? { title: next.document.title, content: next.document.content } : null);
        setDraftError("");
      } catch (error) {
        if (sequence !== detailSequence.current) return;
        setDetail(null);
        setDetailError(
          error instanceof ApiError
            ? `${error.code ?? "ERROR"} · ${error.message}`
            : error instanceof Error
              ? error.message
              : t("atlas.library.detailLoadFailed"),
        );
      } finally {
        if (sequence === detailSequence.current) setDetailLoading(false);
      }
    },
    [t],
  );

  const openDocument = useCallback(
    (id: string, edit = false) => {
      setDetailId(id);
      setDetail(null);
      void loadDetail(id, edit);
    },
    [loadDetail],
  );

  const runGuarded = useCallback(
    (action: () => void) => {
      if (dirty) {
        setPendingAction(() => action);
        return;
      }
      action();
    },
    [dirty],
  );

  const refreshAfterMutation = useCallback(async () => {
    await onRefreshOverview();
    await reloadDocuments();
    if (detailId) await loadDetail(detailId);
  }, [detailId, loadDetail, onRefreshOverview, reloadDocuments]);

  const closeDetail = () => {
    runGuarded(() => {
      detailSequence.current += 1;
      setDetailId(null);
      setDetail(null);
      setDraft(null);
      setDraftError("");
    });
  };

  const selectCollection = (id: CollectionSelection) => {
    runGuarded(() => {
      detailSequence.current += 1;
      setDetailId(null);
      setDetail(null);
      setDraft(null);
      setSelectedCollectionId(id);
    });
  };

  const beginEdit = () => {
    if (!detail) return;
    setDraft({
      title: detail.document.title,
      content: detail.document.content,
    });
    setDraftError("");
  };

  const saveDraft = async () => {
    if (!detail || !draft) return;
    if (!draft.title.trim()) {
      setDraftError(t("atlas.library.document.titleRequired"));
      return;
    }
    setSaving(true);
    setDraftError("");
    try {
      await editAtlasDocument(detail.document.id, {
        expectedVersion: detail.document.contentVersion,
        title: draft.title.trim(),
        content: draft.content,
      });
      setDraft(null);
      await refreshAfterMutation();
    } catch (error) {
      if (error instanceof ApiError) {
        setDraftError(
          error.code === "SOURCE_CHANGED"
            ? t("atlas.library.document.conflict")
            : `${error.code ?? "ERROR"} · ${error.message}`,
        );
      } else {
        setDraftError(
          error instanceof Error ? error.message : t("atlas.library.document.saveFailed"),
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const reloadConflicted = async () => {
    if (!detailId) return;
    setDraft(null);
    await loadDetail(detailId);
  };

  const requestDocumentAction = (
    kind: "read" | "edit" | "versions" | "toggle" | "delete",
    document: AtlasDocumentSummary,
  ) => {
    if (kind === "read") {
      if (document.id === detailId) return;
      runGuarded(() => openDocument(document.id));
      return;
    }
    if (kind === "edit") {
      runGuarded(() => openDocument(document.id, true));
      return;
    }
    if (kind === "versions") {
      return;
    }
    if (kind === "toggle") {
      setConfirmState({
        kind: document.status === "active" ? "disable-document" : "enable-document",
        document,
      });
      return;
    }
    setConfirmState({ kind: "delete-document", document });
  };

  const handleMenu = (document: AtlasDocumentSummary, itemId: string) => {
    if (itemId === "read") {
      runGuarded(() => openDocument(document.id));
    } else if (itemId === "edit") {
      runGuarded(() => {
        openDocument(document.id, true);
      });
    } else if (itemId === "versions") {
      runGuarded(() => {
        setDetailId(document.id);
        setDetail(null);
        void loadDetail(document.id).then(() => setVersionsOpen(true));
      });
    } else if (itemId === "toggle") {
      setConfirmState({
        kind: document.status === "active" ? "disable-document" : "enable-document",
        document,
      });
    } else if (itemId === "delete") {
      setConfirmState({ kind: "delete-document", document });
    }
  };

  const performConfirmedAction = async () => {
    if (!confirmState) return;
    setConfirmLoading(true);
    setActionError("");
    try {
      if (confirmState.kind === "delete-document") {
        await deleteAtlasDocument(confirmState.document.id);
        if (detailId === confirmState.document.id) {
          detailSequence.current += 1;
          setDetailId(null);
          setDetail(null);
          setDraft(null);
        }
        setConfirmState(null);
        await onRefreshOverview();
        await reloadDocuments();
      } else if (
        confirmState.kind === "disable-document" ||
        confirmState.kind === "enable-document"
      ) {
        await setAtlasDocumentEnabled(
          confirmState.document.id,
          confirmState.kind === "enable-document",
        );
        setConfirmState(null);
        await refreshAfterMutation();
      } else if (confirmState.kind === "delete-collection") {
        await deleteAtlasCollection(confirmState.collection.id);
        setConfirmState(null);
        if (selectedCollectionId === confirmState.collection.id) {
          setSelectedCollectionId("all");
          detailSequence.current += 1;
          setDetailId(null);
          setDetail(null);
        }
        await onRefreshOverview();
      } else {
        await setAtlasCollectionEnabled(
          confirmState.collection.id,
          confirmState.kind === "enable-collection",
        );
        setConfirmState(null);
        await onRefreshOverview();
        await reloadDocuments();
      }
    } catch (error) {
      setConfirmState(null);
      setActionError(
        error instanceof ApiError
          ? `${error.code ?? "ERROR"} · ${error.message}`
          : error instanceof Error
            ? error.message
            : t("atlas.library.actionFailed"),
      );
    } finally {
      setConfirmLoading(false);
    }
  };

  const hasActiveFilter = Boolean(debouncedKeyword || indexFilter !== "all");

  const confirmCopy = useMemo(() => {
    if (!confirmState) return { title: "", description: "", tone: "danger" as const };
    if (confirmState.kind === "delete-document") {
      return {
        title: t("atlas.library.document.deleteTitle"),
        description: t("atlas.library.document.deleteDescription"),
        tone: "danger" as const,
      };
    }
    if (confirmState.kind === "disable-document") {
      return {
        title: t("atlas.library.document.disableTitle"),
        description: t("atlas.library.document.disableDescription"),
        tone: "warning" as const,
      };
    }
    if (confirmState.kind === "enable-document") {
      return {
        title: t("atlas.library.document.enableTitle"),
        description: t("atlas.library.document.enableDescription"),
        tone: "default" as const,
      };
    }
    if (confirmState.kind === "delete-collection") {
      return {
        title: t("atlas.library.collection.deleteTitle"),
        description: t("atlas.library.collection.deleteDescription"),
        tone: "danger" as const,
      };
    }
    if (confirmState.kind === "disable-collection") {
      return {
        title: t("atlas.library.collection.disableTitle"),
        description: t("atlas.library.collection.disableDescription"),
        tone: "warning" as const,
      };
    }
    return {
      title: t("atlas.library.collection.enableTitle"),
      description: t("atlas.library.collection.enableDescription"),
      tone: "default" as const,
    };
  }, [confirmState, t]);

  const detailStatus = detail
    ? documentDisplayStatus(
        { ...detail.document, indexStatus: documents.find(doc => doc.id === detail.document.id && doc.contentVersion === detail.document.contentVersion)?.indexStatus ?? detail.indexStatus },
        collectionMap.get(detail.document.collectionId),
        indexStatus,
        model,
      )
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 lg:flex-row">
      <aside className="stable-scrollbar flex max-h-[40vh] min-h-0 shrink-0 flex-col gap-1 overflow-y-auto border-border pb-3 lg:max-h-none lg:w-[210px] lg:border-r lg:pr-3 lg:pb-0">
        <div className="mb-1 flex h-8 shrink-0 items-center justify-between px-2.5">
          <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
            {t("atlas.library.sidebar.title")}
          </span>
          <IconButton
            ariaLabel={t("atlas.library.collection.createTitle")}
            size="sm"
            onClick={() => setCollectionEditor({ open: true, collection: null })}
          >
            <Plus className="h-3.5 w-3.5" />
          </IconButton>
        </div>
        <button
          type="button"
          onClick={() => selectCollection("all")}
          aria-current={selectedCollectionId === "all"}
          className={`flex w-full shrink-0 items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
            selectedCollectionId === "all"
              ? "bg-surface-secondary font-medium text-text-primary"
              : "text-text-secondary hover:bg-surface-secondary/60"
          }`}
        >
          <LibraryBig className="h-4 w-4 shrink-0 text-icon-tertiary" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{t("atlas.library.allDocuments")}</span>
          <span className="text-xs tabular-nums text-text-tertiary">{totalDocuments}</span>
        </button>
        {uncategorized ? (
          <button
            type="button"
            onClick={() => selectCollection(uncategorized.id)}
            aria-current={selectedCollectionId === uncategorized.id}
            className={`flex w-full shrink-0 items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
              selectedCollectionId === uncategorized.id
                ? "bg-surface-secondary font-medium text-text-primary"
                : "text-text-secondary hover:bg-surface-secondary/60"
            }`}
          >
            <Folder className="h-4 w-4 shrink-0 text-icon-tertiary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{uncategorized.name}</span>
            <span className="text-xs tabular-nums text-text-tertiary">
              {uncategorized.activeDocuments + uncategorized.disabledDocuments}
            </span>
          </button>
        ) : null}
        <div className="mt-3 shrink-0 px-2.5 text-[11px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
          {t("atlas.library.sidebar.collections", {
            count: collections.filter((collection) => !collection.isSystem).length,
          })}
        </div>
        <div className="shrink-0 space-y-1">
          {collections
            .filter((collection) => !collection.isSystem)
            .map((collection) => (
              <button
                key={collection.id}
                type="button"
                onClick={() => selectCollection(collection.id)}
                aria-current={selectedCollectionId === collection.id}
                className={`flex w-full shrink-0 items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
                  selectedCollectionId === collection.id
                    ? "bg-surface-secondary font-medium text-text-primary"
                    : "text-text-secondary hover:bg-surface-secondary/60"
                }`}
              >
                <Folder className="h-4 w-4 shrink-0 text-icon-tertiary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate" title={collection.name}>{collection.name}</span>
                {collection.status === "disabled" ? (
                  <span className="shrink-0 text-[11px] text-text-tertiary">
                    {t("atlas.library.collection.disabled")}
                  </span>
                ) : null}
                <span className="text-xs tabular-nums text-text-tertiary">
                  {collection.activeDocuments + collection.disabledDocuments}
                </span>
              </button>
            ))}
        </div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {detailId ? (
          <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto pr-1">
            <button
              type="button"
              onClick={closeDetail}
              className="mb-3 inline-flex items-center gap-1 text-sm text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              {t("atlas.library.document.back")}
            </button>
            {detailLoading ? <Skeleton height={240} /> : null}
            {detailError ? (
              <Alert variant="danger" title={t("atlas.library.detailLoadFailed")}>
                {detailError}
              </Alert>
            ) : null}
            {detail && !detailLoading ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="break-words font-serif text-xl font-bold text-text-primary">
                        {detail.document.title}
                      </h2>
                      {detailStatus ? (
                        <AtlasPill tone={formatStatusTone(detailStatus)}>
                          {t(`atlas.library.status.${detailStatus}`)}
                        </AtlasPill>
                      ) : null}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-tertiary">
                      <span>{collectionMap.get(detail.document.collectionId)?.name}</span>
                      <span>{mediaLabel(detail.document.mediaType, detail.document.title)}</span>
                      <span>
                        {t("atlas.library.document.version")} {detail.document.contentVersion}
                      </span>
                      {detail.document.sourcePath ? (
                        <span className="break-all">{detail.document.sourcePath}</span>
                      ) : (
                        <span>{t("atlas.library.document.noSourcePath")}</span>
                      )}
                      <span>{formatDateTime(detail.document.updatedAt)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {draft ? (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setDraft(null)} disabled={saving}>
                          {t("atlas.common.cancel")}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => void saveDraft()}
                          disabled={saving || !dirty}
                        >
                          {saving ? t("atlas.common.saving") : t("atlas.common.save")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button size="sm" variant="secondary" onClick={beginEdit}>
                          {t("atlas.library.document.edit")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setVersionsOpen(true)}
                        >
                          {t("atlas.library.versions.open")}
                        </Button>
                        <DropdownMenu
                          align="end"
                          trigger={
                            <button
                              type="button"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-ui-control text-text-secondary transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                              aria-label={t("atlas.library.document.moreActions")}
                            >
                              <Ellipsis className="h-4 w-4" />
                            </button>
                          }
                          items={[
                            {
                              id: "toggle",
                              label:
                                detail.document.status === "active"
                                  ? t("atlas.library.document.disable")
                                  : t("atlas.library.document.enable"),
                            },
                            {
                              id: "delete",
                              label: t("atlas.library.document.delete"),
                              tone: "danger",
                            },
                          ]}
                          onSelect={(item) => requestDocumentAction(item.id as "toggle" | "delete", { ...detail.document, indexStatus: detail.indexStatus })}
                        />
                      </>
                    )}
                  </div>
                </div>

                {detailStatus === "excluded" ? (
                  <Alert variant="info" title={t("atlas.library.document.excludedTitle")}>
                    {t("atlas.library.document.excludedDescription")}
                  </Alert>
                ) : null}
                {!modelIsActive(model) ? (
                  <Alert variant="warning" title={t("atlas.library.document.noModelTitle")}>
                    {t("atlas.library.document.noModelDescription")}
                  </Alert>
                ) : null}
                {draftError ? (
                  <Alert
                    variant="danger"
                    title={t("atlas.library.document.saveFailed")}
                    action={
                      draftError.includes(t("atlas.library.document.conflict")) ? (
                        <Button size="xs" variant="outline" onClick={() => void reloadConflicted()}>
                          {t("atlas.common.reload")}
                        </Button>
                      ) : null
                    }
                  >
                    {draftError}
                  </Alert>
                ) : null}

                {draft ? (
                  <div className="space-y-3">
                    <TextInput
                      label={t("atlas.library.document.titleLabel")}
                      value={draft.title}
                      onChange={(title) => setDraft((current) => (current ? { ...current, title } : current))}
                    />
                    <TextArea
                      label={t("atlas.library.document.contentLabel")}
                      value={draft.content}
                      onChange={(content) =>
                        setDraft((current) => (current ? { ...current, content } : current))
                      }
                      rows={18}
                    />
                    <p className="text-xs text-text-tertiary">
                      {t("atlas.library.document.editHint", {
                        version: detail.document.contentVersion,
                      })}
                    </p>
                  </div>
                ) : (
                  <pre className="whitespace-pre-wrap break-words rounded-ui-panel border border-border bg-surface-primary p-4 text-sm leading-7 text-text-primary">
                    {detail.document.content}
                  </pre>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <>
            <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="relative w-[260px] max-w-full min-w-[140px]">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-icon-tertiary"
                    aria-hidden="true"
                  />
                  <input
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    aria-label={t("atlas.library.searchPlaceholder")}
                    placeholder={t("atlas.library.searchPlaceholder")}
                    className="h-8 w-full rounded-ui-control border border-border bg-surface-primary pl-8 pr-3 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <div className="w-[150px] max-w-full">
                  <Select
                    ariaLabel={t("atlas.library.filterLabel")}
                    value={indexFilter}
                    onChange={(value) => setIndexFilter(value as IndexFilter)}
                    compact
                    options={[
                      { value: "all", label: t("atlas.library.filter.all") },
                      { value: "indexed", label: t("atlas.library.filter.indexed") },
                      { value: "pending", label: t("atlas.library.filter.pending") },
                      { value: "excluded", label: t("atlas.library.filter.excluded") },
                    ]}
                  />
                </div>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {selectedCollection ? (
                  <>
                    <IconButton
                      size="sm"
                      ariaLabel={t("atlas.library.collection.editTitle")}
                      title={t("atlas.library.collection.editTitle")}
                      onClick={() =>
                        setCollectionEditor({ open: true, collection: selectedCollection })
                      }
                    >
                      <Pencil className="h-4 w-4" aria-hidden="true" />
                    </IconButton>
                    {!selectedCollection.isSystem ? (
                      <>
                        <IconButton
                          size="sm"
                          ariaLabel={t(selectedCollection.status === "active" ? "atlas.library.collection.disable" : "atlas.library.collection.enable")}
                          title={t(selectedCollection.status === "active" ? "atlas.library.collection.disable" : "atlas.library.collection.enable")}
                          onClick={() =>
                            setConfirmState({
                              kind: selectedCollection.status === "active" ? "disable-collection" : "enable-collection",
                              collection: selectedCollection,
                            })
                          }
                        >
                          {selectedCollection.status === "active" ? (
                            <Ban className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Play className="h-4 w-4" aria-hidden="true" />
                          )}
                        </IconButton>
                        <IconButton
                          ariaLabel={t("atlas.library.collection.deleteTitle")}
                          title={t("atlas.library.collection.deleteTitle")}
                          size="sm"
                          tone="danger"
                          onClick={() =>
                            setConfirmState({
                              kind: "delete-collection",
                              collection: selectedCollection,
                            })
                          }
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </IconButton>
                      </>
                    ) : null}
                  </>
                ) : null}
                <IconButton
                  size="sm"
                  ariaLabel={t("atlas.library.import.open")}
                  title={t("atlas.library.import.open")}
                  onClick={() => setImportOpen(true)}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                </IconButton>
                <IconButton
                  size="sm"
                  ariaLabel={t("atlas.library.compose.create")}
                  title={t("atlas.library.compose.create")}
                  onClick={() => setComposeOpen(true)}
                >
                  <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                </IconButton>
              </div>
            </div>

            {actionError ? (
              <Alert
                variant="danger"
                className="mb-3"
                title={t("atlas.library.actionFailed")}
                onClose={() => setActionError("")}
              >
                {actionError}
              </Alert>
            ) : null}
            {documentsError ? (
              <Alert
                variant="danger"
                className="mb-3"
                title={t("atlas.library.loadFailed")}
                action={
                  <Button size="xs" variant="outline" onClick={() => void retryFirst()}>
                    {t("atlas.common.retry")}
                  </Button>
                }
              >
                {documentsError}
              </Alert>
            ) : null}

            <div className="min-h-0 flex-1">
              {(loading || documentsLoading) && documents.length === 0 ? (
                <Skeleton height={220} />
              ) : documents.length === 0 && !documentsError ? (
                <Result
                  type="empty"
                  size="sm"
                  icon={<FilePlus2 className="h-4 w-4" />}
                  title={
                    hasActiveFilter
                      ? t("atlas.library.noMatchesTitle")
                      : t("atlas.library.emptyTitle")
                  }
                  description={
                    hasActiveFilter
                      ? t("atlas.library.noMatchesDescription")
                      : t("atlas.library.emptyDescription")
                  }
                  action={
                    hasActiveFilter ? null : (
                      <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                        {t("atlas.library.import.open")}
                      </Button>
                    )
                  }
                />
              ) : documents.length > 0 ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-ui-control border border-border/70 bg-surface-primary">
                  <TableVirtuoso
                    style={{ flex: 1, minHeight: 0 }}
                    data={documents}
                    components={documentTableComponents}
                    computeItemKey={(_index, document) => document.id}
                    defaultItemHeight={52}
                    increaseViewportBy={200}
                    fixedHeaderContent={() => (
                      <tr>
                        <th
                          className="border-b border-border px-3 py-2 text-left text-xs font-medium text-text-secondary"
                          style={{ width: "34%" }}
                        >
                          {t("atlas.library.table.name")}
                        </th>
                        <th
                          className="border-b border-border px-3 py-2 text-left text-xs font-medium text-text-secondary"
                          style={{ width: "18%" }}
                        >
                          {t("atlas.library.table.collection")}
                        </th>
                        <th
                          className="border-b border-border px-3 py-2 text-left text-xs font-medium text-text-secondary"
                          style={{ width: "18%" }}
                        >
                          {t("atlas.library.table.status")}
                        </th>
                        <th
                          className="border-b border-border px-3 py-2 text-left text-xs font-medium text-text-secondary"
                          style={{ width: "16%" }}
                        >
                          {t("atlas.library.table.updated")}
                        </th>
                        <th
                          className="border-b border-border px-3 py-2 text-right text-xs font-medium text-text-secondary"
                          style={{ width: 64 }}
                        >
                          {t("atlas.library.table.actions")}
                        </th>
                      </tr>
                    )}
                    endReached={() => {
                      if (!loadMoreError) void loadMore();
                    }}
                    itemContent={(_index, document) => {
                      const display = documentDisplayStatus(
                        document,
                        collectionMap.get(document.collectionId),
                        indexStatus,
                        model,
                      );
                      return (
                        <>
                          <td
                            className="overflow-hidden whitespace-nowrap px-3 py-2 text-xs text-text-primary"
                            style={{ width: "34%" }}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <FileIcon extension={fileExtension(document)} className="h-4 w-4 shrink-0" />
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  className="block max-w-full truncate text-left font-medium text-text-primary hover:text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                                  onClick={() => runGuarded(() => openDocument(document.id))}
                                >
                                  {document.title}
                                </button>
                                <div className="text-[11px] text-text-tertiary">
                                  {mediaLabel(document.mediaType, document.title)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td
                            className="overflow-hidden text-ellipsis whitespace-nowrap px-3 py-2 text-xs text-text-primary"
                            style={{ width: "18%" }}
                          >
                            {collectionMap.get(document.collectionId)?.name ?? document.collectionId}
                          </td>
                          <td
                            className="whitespace-nowrap px-3 py-2 text-xs text-text-primary"
                            style={{ width: "18%" }}
                          >
                            <AtlasPill tone={formatStatusTone(display)}>
                              {t(`atlas.library.status.${display}`)}
                            </AtlasPill>
                          </td>
                          <td
                            className="whitespace-nowrap px-3 py-2 text-xs text-text-secondary"
                            style={{ width: "16%" }}
                          >
                            {formatDateTime(document.updatedAt)}
                          </td>
                          <td
                            className="whitespace-nowrap px-3 py-2 text-right text-xs text-text-primary"
                            style={{ width: 64 }}
                          >
                            <DropdownMenu
                              align="end"
                              sideOffset={4}
                              trigger={
                                <button
                                  type="button"
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-ui-control text-text-secondary transition-colors hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                                  aria-label={t("atlas.library.docActions", { name: document.title })}
                                >
                                  <Ellipsis className="h-4 w-4" />
                                </button>
                              }
                              items={[
                                { id: "read", label: t("atlas.library.document.read") },
                                { id: "edit", label: t("atlas.library.document.edit") },
                                { id: "versions", label: t("atlas.library.versions.open") },
                                {
                                  id: "toggle",
                                  label:
                                    document.status === "active"
                                      ? t("atlas.library.document.disable")
                                      : t("atlas.library.document.enable"),
                                },
                                {
                                  id: "delete",
                                  label: t("atlas.library.document.delete"),
                                  tone: "danger",
                                },
                              ]}
                              onSelect={(item) => handleMenu(document, item.id)}
                            />
                          </td>
                        </>
                      );
                    }}
                  />
                  {loadMoreError ? (
                    <div
                      role="alert"
                      className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-danger-text"
                    >
                      <span className="min-w-0 truncate">{loadMoreError}</span>
                      <Button size="xs" variant="outline" onClick={() => retryMore()}>
                        {t("atlas.common.retry")}
                      </Button>
                    </div>
                  ) : loadingMore ? (
                    <div
                      role="status"
                      className="shrink-0 border-t border-border px-3 py-2 text-center text-xs text-text-tertiary"
                    >
                      {t("atlas.library.loadingMore")}
                    </div>
                  ) : !hasMore ? (
                    <div
                      data-testid="atlas-document-list-end"
                      className="shrink-0 border-t border-border px-3 py-2 text-center text-xs text-text-tertiary"
                    >
                      {t("atlas.library.endOfList", { count: documents.length })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        )}
      </section>

      <CollectionEditorModal
        open={collectionEditor.open}
        collection={collectionEditor.collection}
        onClose={() => setCollectionEditor({ open: false, collection: null })}
        onSaved={(saved) => {
          void (async () => {
            await onRefreshOverview();
            setSelectedCollectionId(saved.id);
          })();
        }}
      />

      <ComposeDialog
        open={composeOpen}
        collections={collections}
        defaultCollectionId={
          selectedCollection?.status === "active"
            ? selectedCollection.id
            : uncategorized?.id ?? ""
        }
        modelActive={modelIsActive(model)}
        onClose={() => setComposeOpen(false)}
        onSaved={(documentId) => {
          void (async () => {
            await onRefreshOverview();
            await reloadDocuments();
            openDocument(documentId);
          })();
        }}
      />

      <ImportDialog
        open={importOpen}
        collections={collections}
        defaultCollectionId={
          selectedCollection?.status === "active"
            ? selectedCollection.id
            : uncategorized?.id ?? ""
        }
        modelActive={modelIsActive(model)}
        onClose={() => setImportOpen(false)}
        onImported={() => {
          void (async () => {
            await onRefreshOverview();
            await reloadDocuments();
          })();
        }}
      />

      {detail ? (
        <VersionsDialog
          open={versionsOpen}
          documentId={detail.document.id}
          versions={detail.versions}
          currentVersion={detail.document.contentVersion}
          currentContent={detail.document.content}
          onClose={() => setVersionsOpen(false)}
        />
      ) : null}

      <AtlasConfirmDialog
        open={pendingAction !== null}
        title={t("atlas.library.document.unsavedTitle")}
        description={t("atlas.library.document.unsavedDescription")}
        tone="warning"
        onCancel={() => setPendingAction(null)}
        onConfirm={() => {
          const action = pendingAction;
          setPendingAction(null);
          setDraft(null);
          onEditingChange(false);
          action?.();
        }}
      />

      <AtlasConfirmDialog
        open={confirmState !== null}
        title={confirmCopy.title}
        description={confirmCopy.description}
        tone={confirmCopy.tone}
        loading={confirmLoading}
        onCancel={() => setConfirmState(null)}
        onConfirm={performConfirmedAction}
      />
    </div>
  );
}
