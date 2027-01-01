import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { WorkbenchTabStrip } from "./WorkbenchTabStrip";
import {
  useWorkbenchRuntime,
  useWorkbenchSelector,
} from "./react";

const AUXILIARY_MIN_WIDTH_PX = 320;
const PRIMARY_MIN_WIDTH_PX = 320;
const SPLIT_DIVIDER_WIDTH_PX = 4;
const MAXIMIZE_SNAP_DISTANCE_PX = 24;
const AUXILIARY_KEYBOARD_STEP_PX = 24;

function maximumAuxiliaryWidth(containerWidth: number) {
  const available = Math.max(0, containerWidth - SPLIT_DIVIDER_WIDTH_PX);
  return Math.max(available - PRIMARY_MIN_WIDTH_PX, available / 2);
}

export function clampAuxiliaryWidth(
  requestedWidth: number,
  containerWidth: number,
) {
  const maxWidth = maximumAuxiliaryWidth(containerWidth);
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
  const cancelDragRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);
  const [containerWidth, setContainerWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => setContainerWidth(container.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
  const activeSessionId = useWorkbenchSelector(
    (state) => state.activeSessionId,
  );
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
  // Maximize is a transient presentation choice, not a persisted split width.
  const [maximizedSessionId, setMaximizedSessionId] = useState<string | null>(null);
  const maximized = auxiliaryOpen && maximizedSessionId === activeSessionId;
  const split = auxiliaryOpen && !maximized;
  const splitWidth = containerWidth === null
    ? auxiliaryWidthPx
    : clampAuxiliaryWidth(auxiliaryWidthPx, containerWidth);
  useLayoutEffect(() => {
    if (!auxiliaryOpen || maximizedSessionId !== activeSessionId) {
      setMaximizedSessionId(null);
    }
  }, [auxiliaryOpen, activeSessionId, maximizedSessionId]);
  useLayoutEffect(() => () => cancelDragRef.current?.(), [activeSessionId, split]);
  const auxiliaryTitle = activeInstance?.title ?? t("app.workbench.title");

  const renderedInstances = useMemo(
    () =>
      group.instanceIds
        .map((instanceId) => instances[instanceId])
        .filter(
          (instance) =>
            Boolean(instance) &&
            (instance.id === group.activeSurfaceId || (instance.keepAlive && !instance.dormant)),
        ),
    [group.activeSurfaceId, group.instanceIds, instances],
  );

  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!split || event.button !== 0) return;
    const container = containerRef.current;
    if (!container) return;
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth <= SPLIT_DIVIDER_WIDTH_PX) return;
    setContainerWidth(containerWidth);
    event.preventDefault();
    cancelDragRef.current?.();
    const target = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startWidth = clampAuxiliaryWidth(auxiliaryWidthPx, containerWidth);
    target.setPointerCapture?.(pointerId);
    setDragging(true);

    const finish = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", finish);
      target.removeEventListener("lostpointercapture", end);
      cancelDragRef.current = null;
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      setDragging(false);
    };
    const end = (pointerEvent: globalThis.PointerEvent) => {
      if (pointerEvent.pointerId === pointerId) finish();
    };
    const move = (pointerEvent: globalThis.PointerEvent) => {
      if (pointerEvent.pointerId !== pointerId) return;
      const width = container.getBoundingClientRect().width;
      if (width <= SPLIT_DIVIDER_WIDTH_PX) return;
      setContainerWidth(width);
      const delta = startX - pointerEvent.clientX;
      const requested = startWidth + delta;
      const limit = maximumAuxiliaryWidth(width);
      runtime.setAuxiliaryWidth(clampAuxiliaryWidth(requested, width));
      if (delta > 0 && requested >= limit + MAXIMIZE_SNAP_DISTANCE_PX) {
        finish();
        setMaximizedSessionId(activeSessionId);
      }
    };
    cancelDragRef.current = finish;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", finish);
    target.addEventListener("lostpointercapture", end);
  };

  const handleResizeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!split || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) {
      return;
    }
    event.preventDefault();

    const containerWidth = containerRef.current?.getBoundingClientRect().width;
    if (containerWidth === undefined || containerWidth <= SPLIT_DIVIDER_WIDTH_PX) return;
    setContainerWidth(containerWidth);
    runtime.setAuxiliaryWidth(
      clampAuxiliaryWidth(
        clampAuxiliaryWidth(auxiliaryWidthPx, containerWidth) +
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
      data-workbench-layout={maximized ? "maximized" : split ? "split-right" : "single"}
      data-workbench-auxiliary={
        activeInstance ? (auxiliaryVisible ? "visible" : "hidden") : "empty"
      }
    >
      <div
        hidden={maximized}
        className={maximized ? "hidden" : "flex min-h-0 min-w-0 flex-1 overflow-hidden"}
        data-workbench-primary=""
      >
        {primary}
      </div>

      <>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`${t("common.actions.resize")} ${auxiliaryTitle}`}
          aria-hidden={!split}
          aria-valuenow={split && containerWidth ? Math.round(100 * splitWidth / containerWidth) : undefined}
          tabIndex={split ? 0 : undefined}
          data-resizing={dragging ? "true" : "false"}
          className="mira-window-no-drag group relative z-10 shrink-0 cursor-col-resize touch-none outline-none transition-[width,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] before:absolute before:inset-y-0 before:-left-1.5 before:right-0 before:content-['']"
          style={{
            width: split ? SPLIT_DIVIDER_WIDTH_PX : 0,
            opacity: split ? 1 : 0,
            pointerEvents: split ? "auto" : "none",
            transition: maximized || dragging ? "none" : undefined,
          }}
          onPointerDown={handleResizePointerDown}
          onKeyDown={handleResizeKeyDown}
        >
          <span
            aria-hidden="true"
            className={[
              "pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 transition-colors duration-150",
              dragging ? "bg-text-tertiary" : "bg-border group-hover:bg-text-tertiary group-focus-visible:bg-text-secondary",
            ].join(" ")}
          />
        </div>
        <aside
          aria-label={auxiliaryTitle}
          aria-hidden={!auxiliaryOpen}
          className="flex min-h-0 shrink-0 flex-col overflow-hidden bg-surface-primary transition-[width,opacity] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: maximized ? "100%" : split ? splitWidth : 0,
            transition: maximized || dragging ? "none" : undefined,
            minWidth: 0,
            opacity: auxiliaryOpen ? 1 : 0,
            pointerEvents: auxiliaryOpen ? "auto" : "none",
          }}
        >
          <header className="mira-window-drag-region flex h-[var(--mira-workspace-header-height)] shrink-0 items-center border-b border-border/70 px-2">
            <WorkbenchTabStrip
              maximized={maximized}
              onToggleMaximized={auxiliaryOpen ? () => setMaximizedSessionId(maximized ? null : activeSessionId) : undefined}
            />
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
                const active = instance.id === activeInstance.id;
                return (
                  <div
                    key={instance.id}
                    data-workbench-surface-id={instance.id}
                    hidden={!active}
                    className="h-full min-h-0 w-full overflow-hidden"
                  >
                    {!definition || instance.unavailableRecovery ? (
                      <div role="status" className="flex h-full items-center justify-center px-6 text-center text-sm text-text-secondary">
                        {t("app.workbench.recoveryUnavailable")}
                      </div>
                    ) : definition.create({
                      owner: {
                        sessionId: activeSessionId,
                        instanceId: instance.id,
                        occurrenceId: instance.occurrenceId,
                      },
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
