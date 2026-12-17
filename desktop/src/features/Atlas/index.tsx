import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Search, Settings } from "lucide-react";
import { useBlocker, useInRouterContext } from "react-router-dom";
import { useTranslation } from "react-i18next";
import InternalConnectorWorkbenchLayout from "@/app/Layouts/InternalConnectorWorkbenchLayout";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import {
  getAtlasIndexStatus,
  getAtlasModel,
  getAtlasRetrieval,
  listAtlasCollections,
  type AtlasCollection,
  type AtlasIndexStatus,
  type AtlasModelView,
  type AtlasRetrievalView,
} from "@/shared/api/atlas";
import { AtlasConfirmDialog } from "./components/AtlasConfirmDialog";
import LibraryPage from "./pages/LibraryPage";
import SearchPage from "./pages/SearchPage";
import SettingsPage from "./pages/SettingsPage";
import { deriveOverview, type AtlasOverviewState } from "./status";

type AtlasOverlay = "search" | "settings";

const overviewDot: Record<AtlasOverviewState["headerState"], string | null> = {
  loading: null,
  unavailable: "bg-danger",
  unconfigured: "bg-warning",
  "authorization-required": "bg-warning",
  "no-generation": "bg-warning",
  "fingerprint-mismatch": "bg-danger",
  pending: "bg-warning",
  stale: "bg-warning",
  ready: null,
};

function AtlasRouteBlocker({ dirty }: { dirty: boolean }) {
  const { t } = useTranslation();
  const blocker = useBlocker(dirty);
  return (
    <AtlasConfirmDialog
      open={blocker.state === "blocked"}
      title={t("atlas.library.document.unsavedTitle")}
      description={t("atlas.library.document.unsavedDescription")}
      tone="warning"
      onCancel={() => {
        if (blocker.state === "blocked") blocker.reset();
      }}
      onConfirm={() => {
        if (blocker.state === "blocked") blocker.proceed();
      }}
    />
  );
}

function AtlasRouteLeaveGuard({ dirty }: { dirty: boolean }) {
  const inRouter = useInRouterContext();
  // The workbench also renders in component tests and previews without a data router.
  return inRouter ? <AtlasRouteBlocker dirty={dirty} /> : null;
}

export default function AtlasWorkbench() {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const [overlay, setOverlay] = useState<AtlasOverlay | null>(null);
  const overlayTriggerRef = useRef<HTMLButtonElement | null>(null);
  const openOverlay = (next: AtlasOverlay, trigger: HTMLButtonElement) => {
    overlayTriggerRef.current = trigger;
    setOverlay(next);
  };
  const closeOverlay = useCallback(() => setOverlay(null), []);
  useEffect(() => {
    if (!overlay && overlayTriggerRef.current) {
      overlayTriggerRef.current.focus();
      overlayTriggerRef.current = null;
    }
  }, [overlay]);
  const [collections, setCollections] = useState<AtlasCollection[]>([]);
  const [indexStatus, setIndexStatus] = useState<AtlasIndexStatus | null>(null);
  const [model, setModel] = useState<AtlasModelView | null>(null);
  const [retrieval, setRetrieval] = useState<AtlasRetrievalView | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState("");
  const [libraryDirty, setLibraryDirty] = useState(false);
  const overviewSequence = useRef(0);
  const refreshOverview = useCallback(async () => {
    const sequence = ++overviewSequence.current;
    const [collectionResult, indexResult, modelResult, retrievalResult] = await Promise.allSettled([
      listAtlasCollections(),
      getAtlasIndexStatus(),
      getAtlasModel(),
      getAtlasRetrieval(),
    ]);
    if (sequence !== overviewSequence.current) return;
    if (collectionResult.status === "fulfilled") setCollections(collectionResult.value);
    setIndexStatus(indexResult.status === "fulfilled" ? indexResult.value : null);
    setModel(modelResult.status === "fulfilled" ? modelResult.value : null);
    setRetrieval(retrievalResult.status === "fulfilled" ? retrievalResult.value : null);
    const firstFailure = [collectionResult, indexResult, modelResult, retrievalResult].find(
      (result) => result.status === "rejected",
    );
    if (firstFailure?.status === "rejected") {
      setOverviewError(
        firstFailure.reason instanceof Error
          ? firstFailure.reason.message
          : t("atlas.overview.loadFailed"),
      );
    } else {
      setOverviewError("");
    }
    setOverviewLoading(false);
  }, [t]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      if (stopped) return;
      if (!document.hidden) await refreshOverview();
      if (!stopped) timer = window.setTimeout(poll, 5000);
    };
    void poll();
    return () => {
      stopped = true;
      overviewSequence.current += 1;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [refreshOverview]);

  const overview = deriveOverview(indexStatus, model, overviewLoading);
  const headerDot = overviewDot[overview.headerState];
  const headerLabel = t(`atlas.overview.${overview.headerState === "authorization-required" ? "authorizationRequired" : overview.headerState === "no-generation" ? "noGeneration" : overview.headerState === "fingerprint-mismatch" ? "fingerprintMismatch" : overview.headerState}`);

  return (
    <InternalConnectorWorkbenchLayout
      title={t("atlas.page.title")}
      icon={<BookOpen />}
      back={inRouter ? { to: "/extensions/connectors?view=internal", label: t("atlas.page.backToConnectors") } : undefined}
      slot={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            aria-haspopup="dialog"
            onClick={(event) => openOverlay("search", event.currentTarget)}
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            {t("atlas.search.title")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="relative"
            aria-haspopup="dialog"
            title={headerLabel}
            onClick={(event) => openOverlay("settings", event.currentTarget)}
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            {t("atlas.settings.title")}
            {headerDot ? (
              <span
                aria-hidden="true"
                data-testid="atlas-settings-status-dot"
                className={"absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-surface-primary " + headerDot}
              />
            ) : null}
          </Button>
        </div>
      }
      notice={overviewError ? (
        <Alert
          variant="danger"
          title={t("atlas.overview.loadFailed")}
          className="mt-3 shrink-0"
          action={
            <Button size="xs" variant="outline" onClick={() => void refreshOverview()}>
              {t("atlas.common.retry")}
            </Button>
          }
        >
          {overviewError}
        </Alert>
      ) : null}
      overlays={(
        <>
          {overlay === "search" ? (
            <SearchPage
              collections={collections}
              indexStatus={indexStatus}
              model={model}
              retrieval={retrieval}
              onClose={closeOverlay}
              onOpenSettings={() => setOverlay("settings")}
            />
          ) : null}
          {overlay === "settings" ? (
            <SettingsPage
              model={model}
              indexStatus={indexStatus}
              onRefreshOverview={refreshOverview}
              onClose={closeOverlay}
            />
          ) : null}
          <AtlasRouteLeaveGuard dirty={libraryDirty} />
        </>
      )}
    >
      <LibraryPage
        collections={collections}
        indexStatus={indexStatus}
        model={model}
        loading={overviewLoading}
        onRefreshOverview={refreshOverview}
        onEditingChange={setLibraryDirty}
      />
    </InternalConnectorWorkbenchLayout>
  );
}
