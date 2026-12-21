import { useEffect, useMemo } from "react";
import { Globe } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { parseBrowserAddress } from "@/features/browser/core/url";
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
    entry: {
      title: i18n.t(key + ".title"),
      description: i18n.t(key + ".entry"),
      icon,
      ...(native ? {
        openAddress: (address: string) => {
          const parsed = parseBrowserAddress(address, window.location.origin);
          if (!parsed.ok) return false;
          openWorkbenchBrowser(runtime, parsed.target.url);
          return true;
        },
      } : {}),
    },
    nativeSurface: native,
    keepAlive: true,
    recovery: {
      manual: true,
      capture: (instance) => {
        const payload = instance.payload as { initialUrl?: unknown } | undefined;
        const url = instance.resourceAddress ?? payload?.initialUrl;
        if (typeof url !== "string") return { version: 1, url: null };
        const parsed = parseBrowserAddress(url);
        return { version: 1, url: parsed.ok ? parsed.target.url : null };
      },
      restore: (checkpoint) => {
        if (!checkpoint || typeof checkpoint !== "object" || !("url" in checkpoint) || !("version" in checkpoint) || checkpoint.version !== 1) return null;
        if (checkpoint.url === null) return {};
        if (typeof checkpoint.url !== "string") return null;
        const parsed = parseBrowserAddress(checkpoint.url);
        return parsed.ok ? { resourceAddress: parsed.target.url, payload: { initialUrl: parsed.target.url } } : null;
      },
    },
    create: (context) => <BrowserWorkbenchSurface key={context.owner.occurrenceId} context={context} native={native} runtime={runtime} />,
  });
}

export function BrowserWorkbenchRegistration() {
  const runtime = useWorkbenchRuntime();
  useEffect(() => registerBrowserWorkbench(runtime), [runtime]);
  return null;
}

function BrowserWorkbenchSurface({ context, native, runtime }: {
  context: WorkbenchSurfaceContext;
  native: boolean;
  runtime: WorkbenchRuntime;
}) {
  const { t } = useTranslation();
  if (!native) {
    return <BrowserMessage>{t(key + ".unavailable")}</BrowserMessage>;
  }
  if (context.instance.dormant) {
    return <BrowserMessage><div className="flex min-w-0 flex-col items-center gap-3">
      <Globe className="h-8 w-8 text-icon-tertiary" aria-hidden="true" />
      <div className="max-w-full truncate text-text-primary">{context.instance.title}</div>
      {context.instance.resourceAddress && <div className="max-w-full break-all text-xs">{context.instance.resourceAddress}</div>}
      <Button size="sm" onClick={() => runtime.resumeSurface(context.owner)}>{t(key + ".restorePage")}</Button>
    </div></BrowserMessage>;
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
  const retryTarget = (url?: string) => coordinator.retryTarget(context.owner, url);
  if (target.status === "failed") return <BrowserMessage>
    <div className="flex min-w-0 flex-col items-center gap-3">
      <div className="max-w-full break-words">{t(key + ".failed", { error: target.error })}</div>
      <Button size="sm" onClick={() => retryTarget()}>{t(key + ".retryAction")}</Button>
    </div>
  </BrowserMessage>;
  if (!controller) return <BrowserMessage>{t(key + ".starting")}</BrowserMessage>;
  return <BrowserChrome controller={controller} visible={context.active && groupVisible}
    lease={target.status === "ready" ? target.reservation.lease : undefined}
    onRetryTarget={retryTarget}
    onClearProfile={target.status === "ready" ? async () => {
      if (await clearDesktopBrowserProfile(target.reservation.lease)) {
        runtime.closeDefinitionInstances(BROWSER_WORKBENCH_DEFINITION_ID);
      }
    } : undefined} />;
}
