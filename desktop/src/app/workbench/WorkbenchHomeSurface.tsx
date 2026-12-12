import { useId, useState } from "react";
import { ArrowRight, Ellipsis, LayoutGrid, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import type { WorkbenchRuntime } from "./runtime";
import type { WorkbenchSurfaceDefinition } from "./types";

const DIRECT_ENTRY_LIMIT = 9;
const LAUNCHER_BUTTON_CLASS = "group flex min-w-0 rounded-ui-panel bg-surface-secondary px-4 py-3 text-left transition-colors duration-150 hover:bg-surface-secondary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";
const LAUNCHER_TILE_CLASS = "min-h-[88px] flex-col items-start justify-between gap-3";
const LAUNCHER_ICON_CLASS = "flex h-6 w-6 shrink-0 items-center justify-center text-icon-secondary transition-colors group-hover:text-icon-primary";
const LAUNCHER_TITLE_CLASS = "min-w-0 flex-1 truncate text-[13px] font-medium text-text-primary";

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
  single,
}: {
  runtime: WorkbenchRuntime;
  definition: WorkbenchSurfaceDefinition;
  single: boolean;
}) {
  const { t } = useTranslation();
  const entry = definition.entry;
  if (!entry) return null;

  return (
    <button
      type="button"
      className={[
        LAUNCHER_BUTTON_CLASS,
        single ? "h-12 w-full items-center gap-3" : LAUNCHER_TILE_CLASS,
      ].join(" ")}
      aria-label={t("app.workbench.start.open", {
        name: entry.title,
      })}
      title={entry.description ?? entry.title}
      onClick={() => openDefinition(runtime, definition)}
    >
      <span className={LAUNCHER_ICON_CLASS}>
        {entry.icon ?? <LayoutGrid className="h-4 w-4" aria-hidden="true" />}
      </span>
      <span className={LAUNCHER_TITLE_CLASS}>
        {entry.title}
      </span>
      {single && <ArrowRight className="h-4 w-4 shrink-0 text-icon-tertiary transition-colors group-hover:text-icon-primary" aria-hidden="true" />}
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
  const singleEntry = launchers.length === 1;
  const directEntries = launchers.slice(0, DIRECT_ENTRY_LIMIT);
  const overflowEntries = launchers.slice(DIRECT_ENTRY_LIMIT);
  const openAddress = launchers.find((definition) => definition.entry?.openAddress)?.entry?.openAddress;
  const [address, setAddress] = useState("");
  const [invalidAddress, setInvalidAddress] = useState(false);
  const errorId = useId();

  return (
    <div className="h-full overflow-y-auto bg-surface-primary">
      <div className="mx-auto grid h-full w-full max-w-[608px] grid-rows-[minmax(24px,1fr)_auto_minmax(24px,2fr)] px-5">
        {launchers.length > 0 ? (
          <div className="row-start-2 w-full min-w-0 space-y-6">
            {openAddress && (
              <form onSubmit={(event) => {
                event.preventDefault();
                if (!address.trim()) return;
                if (openAddress(address)) {
                  setAddress("");
                  setInvalidAddress(false);
                } else {
                  setInvalidAddress(true);
                }
              }}>
                <div className="flex h-12 min-w-0 items-center gap-2 rounded-full border border-border/70 bg-surface-primary px-3.5 shadow-shadow-sm transition-colors focus-within:border-primary">
                  <Search className="h-4 w-4 shrink-0 text-icon-tertiary" aria-hidden="true" />
                  <input
                    className="h-full min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary"
                    aria-label={t("app.workbench.start.address")}
                    placeholder={t("app.workbench.start.address")}
                    aria-invalid={invalidAddress}
                    aria-describedby={invalidAddress ? errorId : undefined}
                    value={address}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => {
                      setAddress(event.target.value);
                      setInvalidAddress(false);
                    }}
                  />
                  <button
                    type="submit"
                    disabled={!address.trim()}
                    aria-label={t("app.workbench.start.openAddress")}
                    title={t("app.workbench.start.openAddress")}
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-icon-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-40"
                  >
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                {invalidAddress && <p id={errorId} role="alert" className="mt-2 px-3 text-xs text-danger-text">{t("app.workbench.browser.invalidAddress")}</p>}
              </form>
            )}
            <div
              data-launcher-layout={singleEntry ? "row" : "grid"}
              className={singleEntry ? "w-full" : "grid grid-cols-[repeat(auto-fill,minmax(min(100%,120px),1fr))] gap-2.5"}
            >
              {directEntries.map((definition) => (
                <LauncherButton
                  key={definition.id}
                  runtime={runtime}
                  definition={definition}
                  single={singleEntry}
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
                      className={`${LAUNCHER_BUTTON_CLASS} ${LAUNCHER_TILE_CLASS}`}
                      aria-label={t("app.workbench.start.more")}
                    >
                      <span className={LAUNCHER_ICON_CLASS}>
                        <Ellipsis className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className={LAUNCHER_TITLE_CLASS}>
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
          </div>
        ) : (
          <div className="row-start-2 w-full rounded-[10px] border border-dashed border-border px-4 py-5 text-center">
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
