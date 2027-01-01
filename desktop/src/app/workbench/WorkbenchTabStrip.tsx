import { useLayoutEffect, useRef } from "react";
import { Maximize, Minimize, PanelRight, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WORKBENCH_HOME_INSTANCE_ID } from "./builtins";
import { useWorkbenchRuntime, useWorkbenchSelector } from "./react";

export function WorkbenchTabStrip({ maximized = false, onToggleMaximized }: {
  maximized?: boolean;
  onToggleMaximized?: () => void;
} = {}) {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const group = useWorkbenchSelector((state) => state.auxiliaryGroup);
  const instances = useWorkbenchSelector((state) => state.instances);
  const tabListRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    tabListRef.current?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [group.activeSurfaceId, group.instanceIds.length]);

  const tabs = group.instanceIds
    .map((instanceId) => instances[instanceId])
    .filter(Boolean);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div
        ref={tabListRef}
        role="tablist"
        aria-label={t("app.workbench.tabs.label")}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto hide-scrollbar"
      >
        {tabs.map((instance) => {
          const active = instance.id === group.activeSurfaceId;
          const definition = runtime.getSurfaceDefinition(instance.definitionId);
          const icon = definition?.icon ?? definition?.entry?.icon;

          return (
            <div
              key={instance.id}
              className={[
                "mira-window-no-drag group flex h-8 shrink-0 min-w-[72px] max-w-[148px] items-center rounded-[8px]",
                "border transition-[background-color,border-color,color] duration-150",
                active
                  ? "border-border/70 bg-surface-secondary text-text-primary"
                  : "border-transparent bg-transparent text-text-secondary hover:bg-surface-secondary/70 hover:text-text-primary",
              ].join(" ")}
              data-workbench-tab-id={instance.id}
              data-workbench-tab-active={active ? "true" : "false"}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                title={instance.title}
                className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-2.5 text-left focus-visible:outline-none"
                onClick={() => runtime.focusSurface(instance.id)}
              >
                {icon ? (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-icon-secondary">
                    {icon}
                  </span>
                ) : null}
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                  {instance.title}
                </span>
              </button>

              {instance.closable ? (
                <button
                  type="button"
                  aria-label={t("app.workbench.tabs.close", {
                    name: instance.title,
                  })}
                  title={t("common.actions.close")}
                  className={[
                    "mr-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]",
                    "text-icon-tertiary transition-[background-color,color,opacity] duration-150",
                    "hover:bg-surface-primary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20",
                    active ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                  ].join(" ")}
                  onClick={() => runtime.closeSurface(instance.id)}
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        aria-label={t("app.workbench.tabs.new")}
        title={t("app.workbench.tabs.new")}
        className="mira-window-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-icon-secondary transition-colors duration-150 hover:bg-surface-secondary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
        onClick={() => runtime.focusSurface(WORKBENCH_HOME_INSTANCE_ID)}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </button>

      {onToggleMaximized && (
        <button
          type="button"
          aria-label={t(maximized ? "app.workbench.restoreAuxiliary" : "app.workbench.maximizeAuxiliary")}
          title={t(maximized ? "app.workbench.restoreAuxiliary" : "app.workbench.maximizeAuxiliary")}
          aria-pressed={maximized}
          className="mira-window-no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-icon-secondary transition-colors duration-150 hover:bg-surface-secondary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
          onClick={onToggleMaximized}
        >
          {maximized ? <Minimize className="h-4 w-4" aria-hidden="true" /> : <Maximize className="h-4 w-4" aria-hidden="true" />}
        </button>
      )}

      <button
        type="button"
        aria-label={t("app.workbench.hideAuxiliary")}
        title={t("app.workbench.hideAuxiliary")}
        aria-expanded={true}
        className="mira-window-no-drag ml-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-icon-secondary transition-[background-color,color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-surface-secondary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 active:scale-[0.96]"
        onClick={() => runtime.setAuxiliaryVisible(false)}
      >
        <PanelRight className="h-[15px] w-[15px]" strokeWidth={1.8} aria-hidden="true" />
      </button>
    </div>
  );
}
