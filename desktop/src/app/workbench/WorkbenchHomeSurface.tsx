import { ArrowUpRight, LayoutGrid } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { WorkbenchRuntime } from "./runtime";

export function WorkbenchHomeSurface({
  runtime,
}: {
  runtime: WorkbenchRuntime;
}) {
  const { t } = useTranslation();
  useStore(runtime.store, (state) => state.registeredDefinitionIds);
  const launchers = runtime.getLauncherDefinitions();

  return (
    <div className="h-full overflow-y-auto bg-surface-primary">
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-5 py-7 sm:px-7">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-ui-control border border-border bg-surface-secondary text-icon-secondary">
            <LayoutGrid className="h-[18px] w-[18px]" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium uppercase tracking-[0.12em] text-text-tertiary">
              {t("app.workbench.start.kicker")}
            </div>
            <h2 className="mt-1 text-xl font-semibold tracking-[-0.01em] text-text-primary">
              {t("app.workbench.start.title")}
            </h2>
            <p className="mt-1.5 max-w-xl text-sm leading-6 text-text-secondary">
              {t("app.workbench.start.description")}
            </p>
          </div>
        </div>

        <section className="mt-8">
          <div className="mb-3 text-xs font-medium uppercase tracking-[0.12em] text-text-tertiary">
            {t("app.workbench.start.available")}
          </div>

          {launchers.length > 0 ? (
            <div className="grid grid-cols-2 gap-3">
              {launchers.map((definition) => {
                const entry = definition.entry;
                if (!entry) return null;

                return (
                  <button
                    key={definition.id}
                    type="button"
                    className="group flex min-h-[88px] items-start gap-3 rounded-ui-panel border border-border bg-surface-primary px-4 py-3.5 text-left shadow-shadow-sm transition-[background-color,border-color,transform,box-shadow] duration-150 hover:-translate-y-px hover:border-border/90 hover:bg-surface-secondary hover:shadow-shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
                    aria-label={t("app.workbench.start.open", {
                      name: entry.title,
                    })}
                    onClick={() =>
                      runtime.openSurface(definition.id, {
                        instanceId: entry.instanceId,
                      })
                    }
                  >
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-ui-control bg-surface-secondary text-icon-secondary transition-colors group-hover:bg-surface-primary group-hover:text-icon-primary">
                      {entry.icon ?? (
                        <LayoutGrid className="h-4 w-4" aria-hidden="true" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-medium text-text-primary">
                        <span className="truncate">{entry.title}</span>
                        <ArrowUpRight
                          className="h-3.5 w-3.5 shrink-0 text-icon-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                          aria-hidden="true"
                        />
                      </span>
                      {entry.description ? (
                        <span className="mt-1 block text-xs leading-5 text-text-secondary">
                          {entry.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-ui-panel border border-dashed border-border bg-surface-secondary px-4 py-5">
              <div className="text-sm font-medium text-text-primary">
                {t("app.workbench.start.empty")}
              </div>
              <div className="mt-1 text-xs leading-5 text-text-secondary">
                {t("app.workbench.start.emptyHint")}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
