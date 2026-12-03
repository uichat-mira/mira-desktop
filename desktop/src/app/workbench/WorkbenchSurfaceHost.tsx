import {
  useCallback,
  useMemo,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/shared/ui/Button";
import {
  useWorkbenchRuntime,
  useWorkbenchSelector,
} from "./react";

const AUXILIARY_MIN_WIDTH_PX = 320;
const AUXILIARY_KEYBOARD_STEP_PX = 24;

export function clampAuxiliaryWidth(
  requestedWidth: number,
  containerWidth: number,
) {
  const maxWidth = Math.max(0, containerWidth * 0.5);
  const minWidth = Math.min(AUXILIARY_MIN_WIDTH_PX, maxWidth);
  return Math.max(minWidth, Math.min(requestedWidth, maxWidth));
}

export function WorkbenchSurfaceHost({
  primary,
}: {
  primary: ReactNode;
}) {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const group = useWorkbenchSelector((state) => state.auxiliaryGroup);
  const instances = useWorkbenchSelector((state) => state.instances);
  const auxiliaryVisible = useWorkbenchSelector(
    (state) => state.auxiliaryVisible,
  );
  const auxiliaryWidthPx = useWorkbenchSelector(
    (state) => state.auxiliaryWidthPx,
  );
  const activeInstance = group.activeSurfaceId
    ? instances[group.activeSurfaceId] ?? null
    : null;
  const auxiliaryOpen = auxiliaryVisible;
  const auxiliaryTitle = activeInstance?.title ?? t("app.workbench.title");

  const renderedInstances = useMemo(
    () =>
      group.instanceIds
        .map((instanceId) => instances[instanceId])
        .filter(
          (instance) =>
            Boolean(instance) &&
            (instance.id === group.activeSurfaceId || instance.keepAlive),
        ),
    [group.activeSurfaceId, group.instanceIds, instances],
  );

  const resizeToClientX = useCallback(
    (clientX: number) => {
      const container = containerRef.current;
      if (!container) return;
      const bounds = container.getBoundingClientRect();
      runtime.setAuxiliaryWidth(
        clampAuxiliaryWidth(bounds.right - clientX, bounds.width),
      );
    },
    [runtime],
  );

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);

    const handlePointerMove = (moveEvent: globalThis.PointerEvent) =>
      resizeToClientX(moveEvent.clientX);
    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();

    const containerWidth =
      containerRef.current?.getBoundingClientRect().width ??
      auxiliaryWidthPx * 2;
    runtime.setAuxiliaryWidth(
      clampAuxiliaryWidth(
        auxiliaryWidthPx +
          (event.key === "ArrowLeft"
            ? AUXILIARY_KEYBOARD_STEP_PX
            : -AUXILIARY_KEYBOARD_STEP_PX),
        containerWidth,
      ),
    );
  };

  return (
    <div
      ref={containerRef}
      className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden"
      data-workbench-layout={auxiliaryOpen ? "split-right" : "single"}
      data-workbench-auxiliary={
        activeInstance ? (auxiliaryVisible ? "visible" : "hidden") : "empty"
      }
    >
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {primary}
      </div>

      <>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`${t("common.actions.resize")} ${auxiliaryTitle}`}
          aria-hidden={!auxiliaryOpen}
          tabIndex={auxiliaryOpen ? 0 : -1}
          className="mira-window-no-drag shrink-0 cursor-col-resize bg-border/70 outline-none transition-[width,opacity,background-color] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-primary/35 focus-visible:bg-primary/45"
          style={{
            width: auxiliaryOpen ? 4 : 0,
            opacity: auxiliaryOpen ? 1 : 0,
            pointerEvents: auxiliaryOpen ? "auto" : "none",
          }}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
        />
        <aside
          aria-label={auxiliaryTitle}
          aria-hidden={!auxiliaryOpen}
          className="flex min-h-0 shrink-0 flex-col overflow-hidden bg-surface-primary transition-[width,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: auxiliaryOpen ? `min(${auxiliaryWidthPx}px, 50%)` : 0,
            minWidth: 0,
            opacity: auxiliaryOpen ? 1 : 0,
            pointerEvents: auxiliaryOpen ? "auto" : "none",
          }}
        >
          <header className="mira-window-drag-region flex h-[var(--mira-workspace-header-height)] shrink-0 items-center gap-2 border-b border-border/70 px-3">
            <div className="min-w-0 flex-1 truncate text-sm font-medium text-text-primary">
              {auxiliaryTitle}
            </div>
            {activeInstance?.closable ? (
              <div className="mira-window-no-drag">
                <IconButton
                  size="xs"
                  ariaLabel={`${t("common.actions.close")} ${activeInstance.title}`}
                  title={t("common.actions.close")}
                  onClick={() => runtime.closeSurface(activeInstance.id)}
                >
                  <X className="h-4 w-4" />
                </IconButton>
              </div>
            ) : null}
          </header>
          <div
            className="relative min-h-0 flex-1 overflow-hidden transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
            style={{
              transform: auxiliaryOpen ? "translateX(0)" : "translateX(12px)",
            }}
          >
            {activeInstance ? (
              renderedInstances.map((instance) => {
                const definition = runtime.getSurfaceDefinition(
                  instance.definitionId,
                );
                if (!definition) return null;
                const active = instance.id === activeInstance.id;
                return (
                  <div
                    key={instance.id}
                    data-workbench-surface-id={instance.id}
                    hidden={!active}
                    className="h-full min-h-0 w-full overflow-hidden"
                  >
                    {definition.create({
                      instance,
                      active,
                      close: () => runtime.closeSurface(instance.id),
                      focus: () => runtime.focusSurface(instance.id),
                    })}
                  </div>
                );
              })
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center text-sm text-text-tertiary">
                {t("app.workbench.empty")}
              </div>
            )}
          </div>
        </aside>
      </>
    </div>
  );
}
