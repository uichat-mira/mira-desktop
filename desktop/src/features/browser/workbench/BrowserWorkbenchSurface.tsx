import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/shared/i18n";
import { IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { openExternalUrl } from "@/shared/platform/desktopRuntime";
import { isDesktopBrowserAvailable } from "@/shared/platform/desktopBrowser";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceContext, WorkbenchSurfaceOwner } from "@/app/workbench/types";
import type { BrowserControllerState } from "@/features/browser/core/controller";
import { BrowserNativeViewport } from "./BrowserNativeViewport";
import {
  BROWSER_WORKBENCH_DEFINITION_ID,
  type BrowserOccurrenceController,
  type BrowserOccurrenceControllerConfig,
} from "./BrowserWorkbenchNativeCoordinator";
import {
  useBrowserOccurrenceController,
  useBrowserNativeTarget,
  useBrowserWorkbenchNativeCoordinator,
} from "./BrowserWorkbenchNativeProvider";

const key = "app.workbench.browser";

export function openWorkbenchBrowser(runtime: WorkbenchRuntime, url?: string) {
  return runtime.openSurface(BROWSER_WORKBENCH_DEFINITION_ID, {
    payload: url ? { initialUrl: url } : undefined,
  });
}

export function browserSourceIsForeground(runtime: WorkbenchRuntime, owner: WorkbenchSurfaceOwner) {
  const state = runtime.store.getState();
  return state.activeSessionId === owner.sessionId &&
    state.auxiliaryVisible &&
    state.auxiliaryGroup.activeSurfaceId === owner.instanceId &&
    state.instances[owner.instanceId]?.occurrenceId === owner.occurrenceId;
}

export function registerBrowserWorkbench(runtime: WorkbenchRuntime, native = isDesktopBrowserAvailable()) {
  const icon = <Globe className="h-4 w-4" aria-hidden="true" />;
  return runtime.registerSurface({
    id: BROWSER_WORKBENCH_DEFINITION_ID,
    kind: "browser",
    title: () => i18n.t(key + ".title"),
    icon,
    entry: { title: i18n.t(key + ".title"), description: i18n.t(key + ".entry"), icon },
    nativeSurface: native,
    keepAlive: true,
    create: (context) => <BrowserWorkbenchSurface key={context.owner.occurrenceId} context={context} native={native} />,
  });
}

export function BrowserWorkbenchRegistration() {
  const runtime = useWorkbenchRuntime();
  useEffect(() => registerBrowserWorkbench(runtime), [runtime]);
  return null;
}

function BrowserWorkbenchSurface({ context, native }: {
  context: WorkbenchSurfaceContext;
  native: boolean;
}) {
  const { t } = useTranslation();
  if (!native) {
    return <BrowserMessage>{t(key + ".unavailable")}</BrowserMessage>;
  }
  return <NativeBrowserSurface context={context} />;
}

function BrowserMessage({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-0 items-center justify-center px-5 text-center text-sm text-text-secondary" role="status">{children}</div>;
}

function NativeBrowserSurface({ context }: { context: WorkbenchSurfaceContext }) {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const coordinator = useBrowserWorkbenchNativeCoordinator();
  const payload = context.instance.payload as { initialUrl?: unknown } | undefined;
  const initialUrl = typeof payload?.initialUrl === "string" ? payload.initialUrl : undefined;
  const config = useMemo<BrowserOccurrenceControllerConfig>(() => ({
    initialUrl,
    createBinding: (owner) => ({
      save: (state) => {
        const address = state.checkpoint?.target.url;
        if (address) runtime.updateSurfaceMetadata(owner, { resourceAddress: address });
      },
      openRequested: (url) => {
        // A hidden/background page must not steal focus or open a tab in a
        // different thread. Native URL policy has already approved this URL.
        if (browserSourceIsForeground(runtime, owner) && coordinator.isPresentable(owner.occurrenceId)) {
          openWorkbenchBrowser(runtime, url);
        }
      },
    }),
    onState: (owner, state) => {
      const frame = state.frame;
      if (frame.address === "observed" && frame.target) {
        runtime.updateSurfaceMetadata(owner, { title: frame.title || frame.target.title });
      }
    },
  }), [runtime, coordinator, initialUrl]);
  const target = useBrowserNativeTarget(context.owner.occurrenceId);
  const controller = useBrowserOccurrenceController(context.owner.occurrenceId, config);
  const groupVisible = useWorkbenchSelector((state) => state.auxiliaryVisible);
  if (target.status === "failed") return <BrowserMessage>{t(key + ".failed", { error: target.error })}</BrowserMessage>;
  if (!controller) return <BrowserMessage>{t(key + ".starting")}</BrowserMessage>;
  return <BrowserChrome controller={controller} visible={context.active && groupVisible} />;
}

export function BrowserChrome({ controller, visible }: {
  controller: BrowserOccurrenceController;
  visible: boolean;
}) {
  const { t } = useTranslation();
  const state: BrowserControllerState = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { frame, addressFailure } = state;
  const current = frame.target?.url ?? state.restoreTarget?.url ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [externalError, setExternalError] = useState(false);
  const presentation = useMemo(() => ({
    present: (bounds: Parameters<BrowserOccurrenceController["present"]>[0]) => controller.present(bounds),
    hide: () => controller.hide(),
  }), [controller]);
  const submit = () => {
    setExternalError(false);
    controller.loadUrl(draft ?? current);
    if (!controller.getSnapshot().addressFailure) setDraft(null);
  };
  const status = externalError ? t(key + ".externalFailed") : addressFailure ? t(key + ".invalidAddress") :
    frame.crashed ? t(key + ".crashed") :
    frame.error ? t(key + ".failed", { error: frame.error.description ?? String(frame.error.code ?? "") }) :
    frame.loading ? t(key + ".loading") : null;
  const showPage = visible && Boolean(frame.target) && !frame.crashed && !frame.error;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface-primary" data-browser-chrome="">
      <form className="mira-window-no-drag flex shrink-0 items-center gap-1 border-b border-border/70 px-2 py-1.5"
        onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <IconButton size="sm" ariaLabel={t(key + ".back")} title={t(key + ".back")} disabled={!frame.canGoBack} onClick={() => { setDraft(null); controller.goBack(); }}><ArrowLeft className="h-4 w-4" /></IconButton>
        <IconButton size="sm" ariaLabel={t(key + ".forward")} title={t(key + ".forward")} disabled={!frame.canGoForward} onClick={() => { setDraft(null); controller.goForward(); }}><ArrowRight className="h-4 w-4" /></IconButton>
        <IconButton size="sm" ariaLabel={t(key + (frame.loading ? ".stop" : ".reload"))} title={t(key + (frame.loading ? ".stop" : ".reload"))} disabled={!current && !frame.loading} onClick={() => {
          setDraft(null);
          if (frame.loading) controller.stop();
          else if (frame.error || frame.crashed) controller.loadUrl(current);
          else controller.reload();
        }}>{frame.loading ? <X className="h-4 w-4" /> : <RotateCw className="h-4 w-4" />}</IconButton>
        <div className="min-w-0 flex-1">
          <TextInput compact ariaLabel={t(key + ".address")} placeholder={t(key + ".placeholder")} value={draft ?? current}
            onChange={setDraft} onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setDraft(null); } }} />
        </div>
        <IconButton size="sm" ariaLabel={t(key + ".external")} title={t(key + ".external")} disabled={frame.address !== "observed" || !frame.target} onClick={() => {
          setExternalError(false);
          if (frame.target) void openExternalUrl(frame.target.url).catch(() => setExternalError(true));
        }}><ExternalLink className="h-4 w-4" /></IconButton>
      </form>
      {status ? <div className="shrink-0 px-3 py-1.5 text-xs text-text-secondary" role="status">{status}</div> : null}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {showPage ? <BrowserNativeViewport presentation={presentation} /> : (
          visible ? <BrowserMessage>{frame.crashed || frame.error ? t(key + ".retry") : t(key + ".empty")}</BrowserMessage> : null
        )}
      </div>
      <div className="shrink-0 px-2 py-1 text-[10px] text-text-tertiary" title={t(key + ".profileHint")}>{t(key + ".profile")}</div>
    </div>
  );
}
