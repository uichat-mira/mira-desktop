import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { getSession } from "@/shared/lib/sessionStorage";
import { localWorkbenchAccountKey } from "@/app/workbench/recovery";
import { onDesktopBrowserObservationQuery } from "@/shared/platform/desktopBrowser";
import { observeBrowserOverlayOcclusion } from "./browserOverlayOcclusion";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import {
  BrowserWorkbenchNativeCoordinator,
  type BrowserNativeTargetSnapshot,
  type BrowserOccurrenceController,
  type BrowserOccurrenceControllerConfig,
} from "./BrowserWorkbenchNativeCoordinator";

const BrowserWorkbenchNativeContext =
  createContext<BrowserWorkbenchNativeCoordinator | null>(null);

export function BrowserWorkbenchNativeProvider({
  children,
}: {
  children: ReactNode;
}) {
  const runtime = useWorkbenchRuntime();
  const [scope, setScope] = useState<{
    runtime: typeof runtime;
    coordinator: BrowserWorkbenchNativeCoordinator;
  } | null>(null);

  useEffect(() => {
    // Each setup owns a fresh coordinator. StrictMode replays effect cleanup
    // and setup; a terminally disposed coordinator must never be restarted.
    const coordinator = new BrowserWorkbenchNativeCoordinator(runtime);
    coordinator.start();
    const stopObservation = onDesktopBrowserObservationQuery(({ threadId, profileId, createTab, expiresAt }) => {
      const token = getSession()?.token;
      if (!token || localWorkbenchAccountKey(token) !== profileId) return null;
      if (createTab) {
        if (!expiresAt || Date.now() >= expiresAt) return null;
        return coordinator.openBackgroundTab(threadId);
      }
      return coordinator.observationTargets(threadId);
    });
    const stopOcclusion = observeBrowserOverlayOcclusion(
      document.body,
      (value) => coordinator.setOccluded(value),
    );
    setScope({ runtime, coordinator });
    return () => {
      stopObservation();
      stopOcclusion();
      coordinator.dispose();
    };
  }, [runtime]);

  // Descendants may open native surfaces in their effects. Expose only the
  // coordinator already subscribed to the current application Workbench.
  if (!scope || scope.runtime !== runtime) return null;
  const { coordinator } = scope;

  return (
    <BrowserWorkbenchNativeContext.Provider value={coordinator}>
      {children}
    </BrowserWorkbenchNativeContext.Provider>
  );
}

export function useBrowserWorkbenchNativeCoordinator() {
  const coordinator = useContext(BrowserWorkbenchNativeContext);
  if (!coordinator) {
    throw new Error(
      "useBrowserWorkbenchNativeCoordinator must be used within BrowserWorkbenchNativeProvider",
    );
  }
  return coordinator;
}

export function useBrowserOccurrenceController(
  occurrenceId: string,
  config: BrowserOccurrenceControllerConfig,
): BrowserOccurrenceController | null {
  const coordinator = useBrowserWorkbenchNativeCoordinator();

  useEffect(() => {
    coordinator.configureController(occurrenceId, config);
  }, [coordinator, occurrenceId, config]);

  return useSyncExternalStore(
    coordinator.subscribe,
    () => coordinator.getController(occurrenceId),
    () => coordinator.getController(occurrenceId),
  );
}

export function useBrowserNativeTarget(
  occurrenceId: string,
): BrowserNativeTargetSnapshot {
  const coordinator = useBrowserWorkbenchNativeCoordinator();
  return useSyncExternalStore(
    coordinator.subscribe,
    () => coordinator.getTarget(occurrenceId),
    () => coordinator.getTarget(occurrenceId),
  );
}
