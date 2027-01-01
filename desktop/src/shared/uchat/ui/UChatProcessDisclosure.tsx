"use client";

import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** View-local choices survive a thread's DOM remount, not app restart.
 * Namespace by thread and native run (or historical message), never tool name. */
export const ProcessDisclosureScope = createContext<{ key: string; choices: Map<string, boolean> } | null>(null);

export function useProcessDisclosureChoice(id: string, defaultOpen: boolean) {
  const scope = useContext(ProcessDisclosureScope);
  const key = JSON.stringify([scope?.key, id]);
  const [local, setLocal] = useState<{key: string; open: boolean}>();
  const open = scope?.choices.get(key) ?? (local?.key === key ? local.open : defaultOpen);
  const setOpen = (value: boolean) => {
    if (scope) {
      // Bound session-only UI memory; recently accessed choices are retained.
      scope.choices.delete(key);
      scope.choices.set(key, value);
      if (scope.choices.size > 4096) {
        const oldest = scope.choices.keys().next().value;
        if (oldest !== undefined) scope.choices.delete(oldest);
      }
    }
    setLocal({key, open: value});
  };
  return [open, setOpen] as const;
}

/** A stable seat: animate disclosure, never the text stream. Do not replay
 * motion on initial mount, and bypass motion for exact Trajectory navigation. */
export function UChatProcessDisclosure({
  open, immediate = false, children, processRow, answerRow,
}: {
  open: boolean; immediate?: boolean; children: ReactNode;
  processRow?: boolean; answerRow?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const initialOpen = useRef(open);
  const previousOpen = useRef(open);
  const animations = useRef<Animation[]>([]);
  const cancel = () => {
    for (const animation of animations.current) animation.cancel();
    animations.current = [];
  };

  useLayoutEffect(() => () => cancel(), []);
  useLayoutEffect(() => {
    if (ref.current) ref.current.inert = !open;
  }, [open]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || (previousOpen.current === open && !(immediate && animations.current.length))) return;
    previousOpen.current = open;
    const fromHeight = element.hidden ? 0 : element.getBoundingClientRect().height;
    const fromOpacity = element.hidden ? 0 : Number(getComputedStyle(element).opacity);
    cancel();
    const settle = () => {
      element.hidden = !open;
      element.style.overflow = "";
      element.style.overflowAnchor = "";
      cancel();
    };
    if (immediate || typeof element.animate !== "function" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      settle();
      return;
    }
    element.hidden = false;
    const toHeight = open ? element.getBoundingClientRect().height : 0;
    if (Math.abs(fromHeight - toHeight) < 0.5) {
      settle();
      return;
    }
    element.style.overflow = "hidden";
    // Exclude moving seats from native scroll anchoring. Stable surrounding
    // content remains eligible; the viewport separately preserves bottom-stick.
    element.style.overflowAnchor = "none";
    const height = element.animate(
      [{height: `${fromHeight}px`}, {height: `${toHeight}px`}],
      {duration: open ? 160 : 110, delay: open ? 0 : 50, easing: "ease", fill: "both"},
    );
    const opacity = element.animate(
      [{opacity: fromOpacity}, {opacity: open ? 1 : 0}],
      {duration: open ? 110 : 70, easing: "ease", fill: "both"},
    );
    animations.current = [height, opacity];
    // Cancellation from a reversal/unmount must not settle a newer animation.
    void Promise.all([height.finished, opacity.finished]).then(() => {
      if (animations.current[0] === height) settle();
    }, () => {});
  }, [open, immediate]);

  return (
    <div ref={ref} hidden={!initialOpen.current}
      aria-hidden={!open || undefined}
      data-uchat-turn-process-row={processRow || undefined}
      data-uchat-turn-answer={answerRow || undefined}>
      <div style={{display: "flow-root"}}>{children}</div>
    </div>
  );
}
