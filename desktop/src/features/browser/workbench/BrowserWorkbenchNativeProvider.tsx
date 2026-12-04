import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from "react";
import { useSyncExternalStore } from "react";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import {
  BrowserWorkbenchNativeCoordinator,
  type BrowserNativeTargetSnapshot,
} from "./BrowserWorkbenchNativeCoordinator";

const BrowserWorkbenchNativeContext =
  createContext<BrowserWorkbenchNativeCoordinator | null>(null);

export function BrowserWorkbenchNativeProvider({
  children,
}: {
  children: ReactNode;
}) {
  const runtime = useWorkbenchRuntime();
  const coordinator = useMemo(
    () => new BrowserWorkbenchNativeCoordinator(runtime),
    [runtime],
  );

  useEffect(() => {
    coordinator.start();
    return () => coordinator.dispose();
  }, [coordinator]);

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

export function useBrowserNativePresentation(occurrenceId: string) {
  const coordinator = useBrowserWorkbenchNativeCoordinator();
  return useMemo(
    () => coordinator.createPresentation(occurrenceId),
    [coordinator, occurrenceId],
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
