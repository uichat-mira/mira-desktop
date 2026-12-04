import { useEffect, useMemo } from "react";
import { Globe } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/shared/i18n";
import { clearDesktopBrowserProfile, isDesktopBrowserAvailable } from "@/shared/platform/desktopBrowser";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceContext, WorkbenchSurfaceOwner } from "@/app/workbench/types";
import { BrowserChrome, BrowserMessage } from "./BrowserChrome";
import {
  BROWSER_WORKBENCH_DEFINITION_ID,
  type BrowserOccurrenceControllerConfig,
} from "./BrowserWorkbenchNativeCoordinator";
import {
  useBrowserOccurrenceController,
  useBrowserNativeTarget,
  useBrowserWorkbenchNativeCoordinator,
} from "./BrowserWorkbenchNativeProvider";

const key = "app.workbench.browser";

function openWorkbenchBrowser(runtime: WorkbenchRuntime, url?: string) {
  return runtime.openSurface(BROWSER_WORKBENCH_DEFINITION_ID, {
    payload: url ? { initialUrl: url } : undefined,
  });
}

function browserSourceIsForeground(
  runtime: WorkbenchRuntime,
  owner: WorkbenchSurfaceOwner,
) {
  const state = runtime.store.getState();
  return state.activeSessionId === owner.sessionId &&
    state.auxiliaryVisible &&
    state.auxiliaryGroup.activeSurfaceId === owner.instanceId &&
    state.instances[owner.instanceId]?.occurrenceId === owner.occurrenceId;
}

export function registerBrowserWorkbench(
  runtime: WorkbenchRuntime,
  native = isDesktopBrowserAvailable(),
) {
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
  return <BrowserChrome controller={controller} visible={context.active && groupVisible}
    onClearProfile={target.status === "ready" ? async () => {
      if (await clearDesktopBrowserProfile(target.reservation.lease)) {
        runtime.closeDefinitionInstances(BROWSER_WORKBENCH_DEFINITION_ID);
      }
    } : undefined} />;
}
