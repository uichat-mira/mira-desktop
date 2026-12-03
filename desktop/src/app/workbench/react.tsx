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
import type { WorkbenchRuntimeState } from "./types";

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

function WorkbenchApplicationStateScope({ children }: { children: ReactNode }) {
  const runtimeRef = useRef<WorkbenchRuntime | null>(null);

  if (!runtimeRef.current) {
    runtimeRef.current = new WorkbenchRuntime();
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
}: {
  sessionKey: string | number;
  children: ReactNode;
}) {
  const scopeKey = `${typeof sessionKey}:${String(sessionKey)}`;
  return (
    <WorkbenchApplicationStateScope key={scopeKey}>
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
