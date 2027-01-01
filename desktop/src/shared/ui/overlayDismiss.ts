import { useLayoutEffect, useRef } from "react";

type Layer = "drawer" | "modal";
type DismissHandler = () => void;

// Modal portals sit above Drawer portals, even if both mount in one render.
const layers: Record<Layer, DismissHandler[]> = { drawer: [], modal: [] };

const handleKeyDown = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented || event.repeat) return;
  const top = layers.modal.at(-1) ?? layers.drawer.at(-1);
  top?.();
};

export function registerEscapeDismiss(dismiss: DismissHandler, layer: Layer = "modal") {
  const stack = layers[layer];
  if (!layers.modal.length && !layers.drawer.length) {
    window.addEventListener("keydown", handleKeyDown);
  }
  stack.push(dismiss);
  return () => {
    const index = stack.lastIndexOf(dismiss);
    if (index !== -1) stack.splice(index, 1);
    if (!layers.modal.length && !layers.drawer.length) {
      window.removeEventListener("keydown", handleKeyDown);
    }
  };
}

export function useEscapeDismiss(layer: Layer, open: boolean, dismiss?: DismissHandler) {
  const current = useRef(dismiss);
  useLayoutEffect(() => {
    current.current = dismiss;
  }, [dismiss]);

  // Keep the open layer in place when its callback changes or dismissal
  // is temporarily disabled. Escape must never fall through to its parent.
  useLayoutEffect(() => {
    if (open) return registerEscapeDismiss(() => current.current?.(), layer);
  }, [layer, open]);
}
