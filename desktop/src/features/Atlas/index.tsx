import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useBlocker, useInRouterContext } from "react-router-dom";
import { useTranslation } from "react-i18next";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import {
  getAtlasIndexStatus,
  getAtlasModel,
  listAtlasCollections,
  type AtlasCollection,
  type AtlasIndexStatus,
  type AtlasModelView,
} from "@/shared/api/atlas";
import { AtlasConfirmDialog } from "./components/AtlasConfirmDialog";
import { AtlasPill, type AtlasPillTone } from "./components/AtlasPill";
import LibraryPage from "./pages/LibraryPage";
import SearchPage from "./pages/SearchPage";
import SettingsPage from "./pages/SettingsPage";
import { deriveOverview, type AtlasOverviewState } from "./status";

export type AtlasTab = "library" | "search" | "settings";

const tabs: AtlasTab[] = ["library", "search", "settings"];

const overviewTone: Record<AtlasOverviewState["headerState"], AtlasPillTone> = {
  loading: "neutral",
  unavailable: "danger",
  unconfigured: "warning",
  "authorization-required": "warning",
  "no-generation": "warning",
  "fingerprint-mismatch": "danger",
  pending: "warning",
  stale: "warning",
  ready: "success",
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
  const [tab, setTab] = useState<AtlasTab>("library");
  const [collections, setCollections] = useState<AtlasCollection[]>([]);
  const [indexStatus, setIndexStatus] = useState<AtlasIndexStatus | null>(null);
  const [model, setModel] = useState<AtlasModelView | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState("");
  const [libraryDirty, setLibraryDirty] = useState(false);
  const [pendingTab, setPendingTab] = useState<AtlasTab | null>(null);
  const tabRefs = useRef<Partial<Record<AtlasTab, HTMLButtonElement | null>>>({});

  const overviewSequence = useRef(0);
  const refreshOverview = useCallback(async () => {
    const sequence = ++overviewSequence.current;
    const [collectionResult, indexResult, modelResult] = await Promise.allSettled([
      listAtlasCollections(),
      getAtlasIndexStatus(),
      getAtlasModel(),
    ]);
    if (sequence !== overviewSequence.current) return;
    if (collectionResult.status === "fulfilled") setCollections(collectionResult.value);
    setIndexStatus(indexResult.status === "fulfilled" ? indexResult.value : null);
    setModel(modelResult.status === "fulfilled" ? modelResult.value : null);
    const firstFailure = [collectionResult, indexResult, modelResult].find(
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

  const switchTab = useCallback((next: AtlasTab) => {
    setTab(next);
    setPendingTab(null);
  }, []);

  const requestTab = useCallback(
    (next: AtlasTab) => {
      if (next === tab) return;
      if (libraryDirty) {
        setPendingTab(next);
        return;
      }
      switchTab(next);
    },
    [libraryDirty, switchTab, tab],
  );

  const overview = deriveOverview(indexStatus, model, overviewLoading);
  const headerTone = overviewTone[overview.headerState];
  const headerLabel = t(`atlas.overview.${overview.headerState === "authorization-required" ? "authorizationRequired" : overview.headerState === "no-generation" ? "noGeneration" : overview.headerState === "fingerprint-mismatch" ? "fingerprintMismatch" : overview.headerState}`);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const index = tabs.indexOf(tab);
    let next: AtlasTab | null = null;
    if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
    if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
    if (event.key === "Home") next = tabs[0];
    if (event.key === "End") next = tabs[tabs.length - 1];
    if (!next) return;
    event.preventDefault();
    requestTab(next);
    if (!libraryDirty) tabRefs.current[next]?.focus();
  };

  return (
    <AppPageLayout
      miniTitle="Atlas"
      title={t("atlas.page.title")}
      description={t("atlas.page.description")}
      scrollBody={false}
      slot={
        <button
          type="button"
          className="flex items-center gap-1 rounded-ui-control px-1 py-0.5 transition-colors hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
          onClick={() => requestTab("settings")}
          aria-label={t("atlas.overview.openSettings")}
        >
          <AtlasPill tone={headerTone}>{headerLabel}</AtlasPill>
          <ChevronRight className="h-3.5 w-3.5 text-icon-tertiary" aria-hidden="true" />
        </button>
      }
    >
      <div
        role="tablist"
        aria-label={t("atlas.page.tabsLabel")}
        className="flex shrink-0 items-center gap-5 border-b border-border"
      >
        {tabs.map((item) => {
          const selected = tab === item;
          return (
            <button
              key={item}
              ref={(element) => {
                tabRefs.current[item] = element;
              }}
              type="button"
              role="tab"
              id={`atlas-tab-${item}`}
              aria-selected={selected}
              aria-controls={`atlas-panel-${item}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => requestTab(item)}
              onKeyDown={handleTabKeyDown}
              className={`-mb-px border-b-2 px-0.5 pb-2.5 pt-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 ${
                selected
                  ? "border-primary font-semibold text-text-primary"
                  : "border-transparent text-text-tertiary hover:text-text-primary"
              }`}
            >
              {t(`atlas.page.tabs.${item}`)}
            </button>
          );
        })}
      </div>

      {overviewError ? (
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

      <div
        id={`atlas-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`atlas-tab-${tab}`}
        className="min-h-0 flex-1 pt-4"
      >
        {tab === "library" ? (
          <LibraryPage
            collections={collections}
            indexStatus={indexStatus}
            model={model}
            loading={overviewLoading}
            onRefreshOverview={refreshOverview}
            onEditingChange={setLibraryDirty}
          />
        ) : null}
        {tab === "search" ? (
          <SearchPage
            collections={collections}
            indexStatus={indexStatus}
            model={model}
            onOpenSettings={() => requestTab("settings")}
          />
        ) : null}
        {tab === "settings" ? (
          <SettingsPage
            model={model}
            indexStatus={indexStatus}
            onRefreshOverview={refreshOverview}
          />
        ) : null}
      </div>

      <AtlasConfirmDialog
        open={pendingTab !== null}
        title={t("atlas.library.document.unsavedTitle")}
        description={t("atlas.library.document.unsavedDescription")}
        tone="warning"
        onCancel={() => setPendingTab(null)}
        onConfirm={() => {
          setLibraryDirty(false);
          if (pendingTab) {
            switchTab(pendingTab);
            tabRefs.current[pendingTab]?.focus();
          }
        }}
      />
      <AtlasRouteLeaveGuard dirty={libraryDirty} />
    </AppPageLayout>
  );
}
