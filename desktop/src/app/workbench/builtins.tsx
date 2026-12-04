import { Compass } from "lucide-react";
import i18n from "@/shared/i18n";
import type { WorkbenchRuntime } from "./runtime";
import { WorkbenchHomeSurface } from "./WorkbenchHomeSurface";

export const WORKBENCH_HOME_DEFINITION_ID = "workbench-home";
export const WORKBENCH_HOME_INSTANCE_ID = "workbench-home:root";

export function ensureWorkbenchHome(runtime: WorkbenchRuntime) {
  if (!runtime.getSurfaceDefinition(WORKBENCH_HOME_DEFINITION_ID)) {
    return false;
  }
  if (runtime.store.getState().instances[WORKBENCH_HOME_INSTANCE_ID]) {
    return false;
  }

  runtime.openSurface(WORKBENCH_HOME_DEFINITION_ID, {
    instanceId: WORKBENCH_HOME_INSTANCE_ID,
  });
  runtime.setAuxiliaryVisible(false);
  return true;
}

export function registerWorkbenchBuiltins(runtime: WorkbenchRuntime) {
  const unregisterHome = runtime.registerSurface({
    id: WORKBENCH_HOME_DEFINITION_ID,
    kind: "workbench-home",
    icon: <Compass className="h-3.5 w-3.5" aria-hidden="true" />,
    title: () => i18n.t("app.workbench.start.title"),
    keepAlive: true,
    closable: false,
    create: () => <WorkbenchHomeSurface runtime={runtime} />,
  });

  ensureWorkbenchHome(runtime);

  return () => {
    unregisterHome();
  };
}
