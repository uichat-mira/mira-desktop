import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowLeft,
  ClipboardPaste,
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
import { Select } from "@/shared/ui/Select";
import Skeleton from "@/shared/ui/Skeleton";
import Table from "@/shared/ui/Table";
import {
  deleteAtlasCollection,
  deleteAtlasDocument,
  editAtlasDocument,
  getAtlasDocument,
  listAtlasDocuments,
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
import ComposeDialog, { type ComposeMode } from "../components/ComposeDialog";
import ImportDialog from "../components/ImportDialog";
import VersionsDialog from "../components/VersionsDialog";
import {
  documentDisplayStatus,
  modelIsActive,
  statusFilterMatches,
  type DocumentDisplayStatus,
} from "../status";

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
  const [documents, setDocuments] = useState<AtlasDocumentSummary[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [documentsError, setDocumentsError] = useState("");
  const [keyword, setKeyword] = useState("");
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
  const [composeMode, setComposeMode] = useState<ComposeMode | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const [actionError, setActionError] = useState("");

  const documentsSequence = useRef(0);
  const detailSequence = useRef(0);
  const activeSelection = useRef(selectedCollectionId);
  activeSelection.current = selectedCollectionId;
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

  const loadDocuments = useCallback(
    async (collectionId: CollectionSelection, silent = false) => {
      if (collectionId !== activeSelection.current) return;
      const sequence = ++documentsSequence.current;
      if (!silent) setDocumentsLoading(true);
      setDocumentsError("");
      try {
        const next = await listAtlasDocuments(
          collectionId === "all" ? {} : { collectionId },
        );
        if (sequence === documentsSequence.current && collectionId === activeSelection.current) setDocuments(next);
      } catch (error) {
        if (sequence !== documentsSequence.current || collectionId !== activeSelection.current) return;
        setDocumentsError(
          error instanceof Error ? error.message : t("atlas.library.loadFailed"),
        );
      } finally {
        if (sequence === documentsSequence.current) setDocumentsLoading(false);
      }
    },
    [t],
  );

  useEffect(() => {
    void loadDocuments(selectedCollectionId);
    return () => { documentsSequence.current += 1; };
  }, [loadDocuments, selectedCollectionId]);

  const corpusVersion = indexStatus?.corpusVersion;
  const generationId = indexStatus?.activeGeneration?.id;
  const listRevision = useRef({ corpusVersion, generationId });
  useEffect(() => {
    const before = listRevision.current;
    listRevision.current = { corpusVersion, generationId };
    if (before.corpusVersion !== corpusVersion || before.generationId !== generationId) {
      void loadDocuments(selectedCollectionId, true);
    }
  }, [corpusVersion, generationId, selectedCollectionId, loadDocuments]);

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
    await loadDocuments(selectedCollectionId);
    if (detailId) await loadDetail(detailId);
  }, [detailId, loadDocuments, loadDetail, onRefreshOverview, selectedCollectionId]);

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
        await loadDocuments(selectedCollectionId);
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
        await loadDocuments("all");
      } else {
        await setAtlasCollectionEnabled(
          confirmState.collection.id,
          confirmState.kind === "enable-collection",
        );
        setConfirmState(null);
        await onRefreshOverview();
        await loadDocuments(selectedCollectionId);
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

  const filteredDocuments = useMemo(() => {
    const trimmed = keyword.trim().toLowerCase();
    return documents.filter((document) => {
      if (trimmed && !document.title.toLowerCase().includes(trimmed)) return false;
      const display = documentDisplayStatus(
        document,
        collectionMap.get(document.collectionId),
        indexStatus,
        model,
      );
      return statusFilterMatches(display, indexFilter);
    });
  }, [collectionMap, documents, indexFilter, indexStatus, keyword, model]);

  const collectionTitle =
    selectedCollectionId === "all"
      ? t("atlas.library.allDocuments")
      : selectedCollection?.name ?? t("atlas.library.loadFailed");
  const collectionDescription =
    selectedCollectionId === "all"
      ? t("atlas.library.allDescription")
      : selectedCollection?.description ?? "";

  const columns: ColumnDef<AtlasDocumentSummary>[] = [
    {
      accessorKey: "title",
      header: t("atlas.library.table.name"),
      meta: { width: "34%", ellipsisTooltip: true },
      cell: ({ row }) => (
        <div className="flex min-w-0 items-center gap-2">
          <FileIcon extension={fileExtension(row.original)} className="h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <button
              type="button"
              className="block max-w-full truncate text-left font-medium text-text-primary hover:text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
              onClick={() => runGuarded(() => openDocument(row.original.id))}
            >
              {row.original.title}
            </button>
            <div className="text-[11px] text-text-tertiary">
              {mediaLabel(row.original.mediaType, row.original.title)}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "collection",
      header: t("atlas.library.table.collection"),
      meta: { width: "18%" },
      cell: ({ row }) =>
        collectionMap.get(row.original.collectionId)?.name ?? row.original.collectionId,
    },
    {
      id: "status",
      header: t("atlas.library.table.status"),
      meta: { width: "18%" },
      cell: ({ row }) => {
        const display = documentDisplayStatus(
          row.original,
          collectionMap.get(row.original.collectionId),
          indexStatus,
          model,
        );
        return (
          <AtlasPill tone={formatStatusTone(display)}>
            {t(`atlas.library.status.${display}`)}
          </AtlasPill>
        );
      },
    },
    {
      accessorKey: "updatedAt",
      header: t("atlas.library.table.updated"),
      meta: { width: "16%", muted: true },
      cell: ({ row }) => formatDateTime(row.original.updatedAt),
    },
    {
      id: "actions",
      header: t("atlas.library.table.actions"),
      meta: { width: 64, align: "right" },
      cell: ({ row }) => (
        <DropdownMenu
          align="end"
          sideOffset={4}
          trigger={
            <button
              type="button"
              className="inline-flex h-7 w-7 items-center justify-center rounded-ui-control text-text-secondary transition-colors hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
              aria-label={t("atlas.library.docActions", { name: row.original.title })}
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
                row.original.status === "active"
                  ? t("atlas.library.document.disable")
                  : t("atlas.library.document.enable"),
            },
            {
              id: "delete",
              label: t("atlas.library.document.delete"),
              tone: "danger",
            },
          ]}
          onSelect={(item) => handleMenu(row.original, item.id)}
        />
      ),
    },
  ];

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
      <aside className="flex shrink-0 flex-col gap-1 border-border pb-3 lg:w-[210px] lg:border-r lg:pr-4 lg:pb-0">
        <div className="mb-1 flex items-center justify-between px-2">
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
          className={`flex w-full items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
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
            className={`flex w-full items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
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
        <div className="mt-3 px-2 text-[11px] font-medium uppercase tracking-[0.12em] text-text-tertiary">
          {t("atlas.library.sidebar.collections", {
            count: collections.filter((collection) => !collection.isSystem).length,
          })}
        </div>
        <div className="stable-scrollbar min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
          {collections
            .filter((collection) => !collection.isSystem)
            .map((collection) => (
              <button
                key={collection.id}
                type="button"
                onClick={() => selectCollection(collection.id)}
                aria-current={selectedCollectionId === collection.id}
                className={`flex w-full items-center gap-2 rounded-ui-control px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
                  selectedCollectionId === collection.id
                    ? "bg-surface-secondary font-medium text-text-primary"
                    : "text-text-secondary hover:bg-surface-secondary/60"
                }`}
              >
                <Folder className="h-4 w-4 shrink-0 text-icon-tertiary" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{collection.name}</span>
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
            <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="break-words font-serif text-lg font-semibold text-text-primary">
                    {collectionTitle}
                  </h2>
                  {selectedCollection?.status === "disabled" ? (
                    <AtlasPill tone="neutral">{t("atlas.library.collection.disabled")}</AtlasPill>
                  ) : null}
                  {selectedCollection ? (
                    <span className="text-xs text-text-tertiary">
                      {t("atlas.library.collection.documentCount", {
                        count:
                          selectedCollection.activeDocuments +
                          selectedCollection.disabledDocuments,
                      })}
                    </span>
                  ) : null}
                </div>
                {collectionDescription ? (
                  <p className="mt-1 max-w-3xl text-sm leading-6 text-text-secondary">
                    {collectionDescription}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedCollection ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setCollectionEditor({ open: true, collection: selectedCollection })
                      }
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      {t("atlas.library.collection.edit")}
                    </Button>
                    {!selectedCollection.isSystem ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setConfirmState({
                              kind:
                                selectedCollection.status === "active"
                                  ? "disable-collection"
                                  : "enable-collection",
                              collection: selectedCollection,
                            })
                          }
                        >
                          {selectedCollection.status === "active" ? (
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <Play className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          {selectedCollection.status === "active"
                            ? t("atlas.library.collection.disable")
                            : t("atlas.library.collection.enable")}
                        </Button>
                        <IconButton
                          ariaLabel={t("atlas.library.collection.deleteTitle")}
                          size="sm"
                          tone="danger"
                          onClick={() =>
                            setConfirmState({
                              kind: "delete-collection",
                              collection: selectedCollection,
                            })
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </IconButton>
                      </>
                    ) : null}
                  </>
                ) : null}
              </div>
            </div>

            <div className="mb-3 flex flex-wrap items-center gap-2">
              <div className="relative min-w-[160px] flex-1 sm:max-w-[280px]">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-icon-tertiary"
                  aria-hidden="true"
                />
                <input
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  aria-label={t("atlas.library.searchPlaceholder")}
                  placeholder={t("atlas.library.searchPlaceholder")}
                  className="h-9 w-full rounded-ui-control border border-border bg-surface-primary pl-8 pr-3 text-sm text-text-primary placeholder:text-text-tertiary focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div className="w-[170px]">
                <Select
                  label={t("atlas.library.filterLabel")}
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
              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("atlas.library.import.open")}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setComposeMode("create")}>
                  <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("atlas.library.compose.create")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setComposeMode("paste")}>
                  <ClipboardPaste className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("atlas.library.compose.paste")}
                </Button>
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
                  <Button size="xs" variant="outline" onClick={() => void loadDocuments(selectedCollectionId)}>
                    {t("atlas.common.retry")}
                  </Button>
                }
              >
                {documentsError}
              </Alert>
            ) : null}

            <div className="min-h-0 flex-1">
              {loading || documentsLoading ? (
                <Skeleton height={220} />
              ) : documentsError ? null : filteredDocuments.length === 0 ? (
                <Result
                  type="empty"
                  size="sm"
                  icon={<FilePlus2 className="h-4 w-4" />}
                  title={
                    documents.length === 0
                      ? t("atlas.library.emptyTitle")
                      : t("atlas.library.noMatchesTitle")
                  }
                  description={
                    documents.length === 0
                      ? t("atlas.library.emptyDescription")
                      : t("atlas.library.noMatchesDescription")
                  }
                  action={
                    documents.length === 0 ? (
                      <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                        {t("atlas.library.import.open")}
                      </Button>
                    ) : null
                  }
                />
              ) : (
                <Table
                  data={filteredDocuments}
                  columns={columns}
                  stickyHeader
                  compact
                  className="h-full"
                />
              )}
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
        open={composeMode !== null}
        mode={composeMode ?? "create"}
        collections={collections}
        defaultCollectionId={
          selectedCollection?.status === "active"
            ? selectedCollection.id
            : uncategorized?.id ?? ""
        }
        modelActive={modelIsActive(model)}
        onClose={() => setComposeMode(null)}
        onSaved={(documentId) => {
          void (async () => {
            await onRefreshOverview();
            await loadDocuments(selectedCollectionId);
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
            await loadDocuments(selectedCollectionId);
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
