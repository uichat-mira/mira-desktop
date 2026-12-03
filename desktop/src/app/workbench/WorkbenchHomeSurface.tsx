import { Ellipsis, LayoutGrid } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import type { WorkbenchRuntime } from "./runtime";
import type { WorkbenchSurfaceDefinition } from "./types";

const DIRECT_ENTRY_LIMIT = 9;

function openDefinition(
  runtime: WorkbenchRuntime,
  definition: WorkbenchSurfaceDefinition,
) {
  runtime.openSurface(definition.id, {
    instanceId: definition.entry?.instanceId,
  });
}

function LauncherButton({
  runtime,
  definition,
}: {
  runtime: WorkbenchRuntime;
  definition: WorkbenchSurfaceDefinition;
}) {
  const { t } = useTranslation();
  const entry = definition.entry;
  if (!entry) return null;

  return (
    <button
      type="button"
      className="group flex min-h-[66px] items-center gap-3 rounded-[10px] border border-border bg-surface-primary px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
      aria-label={t("app.workbench.start.open", {
        name: entry.title,
      })}
      onClick={() => openDefinition(runtime, definition)}
    >
      <span className="flex h-6 w-6 shrink-0 items-center justify-center text-icon-secondary transition-colors group-hover:text-icon-primary">
        {entry.icon ?? <LayoutGrid className="h-4 w-4" aria-hidden="true" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-text-primary">
          {entry.title}
        </span>
        {entry.description ? (
          <span className="mt-0.5 block truncate text-xs leading-5 text-text-tertiary">
            {entry.description}
          </span>
        ) : null}
      </span>
    </button>
  );
}

export function WorkbenchHomeSurface({
  runtime,
}: {
  runtime: WorkbenchRuntime;
}) {
  const { t } = useTranslation();
  useStore(runtime.store, (state) => state.registeredDefinitionIds);
  const launchers = runtime.getLauncherDefinitions();
  const directEntries = launchers.slice(0, DIRECT_ENTRY_LIMIT);
  const overflowEntries = launchers.slice(DIRECT_ENTRY_LIMIT);

  return (
    <div className="h-full overflow-y-auto bg-surface-primary">
      <div className="mx-auto flex min-h-full w-full max-w-[760px] items-center px-6 py-12">
        {launchers.length > 0 ? (
          <div className="grid w-full grid-cols-2 gap-3">
            {directEntries.map((definition) => (
              <LauncherButton
                key={definition.id}
                runtime={runtime}
                definition={definition}
              />
            ))}

            {overflowEntries.length > 0 ? (
              <DropdownMenu
                align="end"
                side="bottom"
                sideOffset={6}
                trigger={
                  <button
                    type="button"
                    className="flex min-h-[66px] items-center gap-3 rounded-[10px] border border-dashed border-border bg-surface-primary px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                    aria-label={t("app.workbench.start.more")}
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center text-icon-secondary">
                      <Ellipsis className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="text-sm font-medium text-text-primary">
                      {t("app.workbench.start.more")}
                    </span>
                  </button>
                }
                items={overflowEntries.map((definition) => ({
                  id: definition.id,
                  label: definition.entry?.title ?? definition.id,
                  leadingIcon: definition.entry?.icon,
                }))}
                onSelect={(item) => {
                  const definition = overflowEntries.find(
                    (candidate) => candidate.id === item.id,
                  );
                  if (definition) openDefinition(runtime, definition);
                }}
              />
            ) : null}
          </div>
        ) : (
          <div className="w-full rounded-[10px] border border-dashed border-border px-4 py-5 text-center">
            <div className="text-sm font-medium text-text-primary">
              {t("app.workbench.start.empty")}
            </div>
            <div className="mt-1 text-xs leading-5 text-text-tertiary">
              {t("app.workbench.start.emptyHint")}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
