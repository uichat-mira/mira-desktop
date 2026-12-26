import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { WorkbenchRuntime } from "./runtime";
import { registerWorkbenchBuiltins } from "./builtins";
import type { WorkbenchRuntimeState, WorkbenchSurfaceOwner } from "./types";
import type { WorkbenchRecoveryStore } from "./recovery";

const WorkbenchRuntimeContext = createContext<WorkbenchRuntime | null>(null);

export function WorkbenchRuntimeProvider({
  runtime,
  children,
}: {
  runtime: WorkbenchRuntime;
  children: ReactNode;
}) {
  return (
    <WorkbenchRuntimeContext.Provider value={runtime}>
      {children}
    </WorkbenchRuntimeContext.Provider>
  );
}

function WorkbenchApplicationStateScope({ children, recovery }: { children: ReactNode; recovery?: WorkbenchRecoveryStore }) {
  const runtimeRef = useRef<WorkbenchRuntime | null>(null);

  if (!runtimeRef.current) {
    runtimeRef.current = new WorkbenchRuntime(recovery);
  }

  const runtime = runtimeRef.current;

  useEffect(() => {
    const unregisterBuiltins = registerWorkbenchBuiltins(runtime);

    return () => {
      unregisterBuiltins();
      runtime.dispose();
    };
  }, [runtime]);

  return (
    <WorkbenchRuntimeProvider runtime={runtime}>
      {children}
    </WorkbenchRuntimeProvider>
  );
}

export function WorkbenchApplicationStateProvider({
  sessionKey,
  children,
  recovery,
}: {
  sessionKey: string | number;
  children: ReactNode;
  recovery?: WorkbenchRecoveryStore;
}) {
  const scopeKey = `${typeof sessionKey}:${String(sessionKey)}`;
  return (
    <WorkbenchApplicationStateScope key={scopeKey} recovery={recovery}>
      {children}
    </WorkbenchApplicationStateScope>
  );
}

export function useWorkbenchRuntime() {
  const runtime = useContext(WorkbenchRuntimeContext);
  if (!runtime) {
    throw new Error(
      "useWorkbenchRuntime must be used within WorkbenchRuntimeProvider",
    );
  }
  return runtime;
}

export function useWorkbenchSelector<T>(
  selector: (state: WorkbenchRuntimeState) => T,
) {
  const runtime = useWorkbenchRuntime();
  return useStore(runtime.store, selector);
}

// Mount only after the provider has validated the restored target. The runtime
// rechecks session, selection and occurrence before starting a resource.
export function ResumeOnVisible({ owner }: { owner: WorkbenchSurfaceOwner }) {
  const runtime = useWorkbenchRuntime();
  const visible = useWorkbenchSelector(state => state.auxiliaryVisible);
  useEffect(() => {
    if (!visible) return;
    const resume = () => {
      if (!document.hidden) runtime.resumeSurface(owner);
    };
    if (!document.hidden) return resume();
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [runtime, visible, owner]);
  return null;
}
