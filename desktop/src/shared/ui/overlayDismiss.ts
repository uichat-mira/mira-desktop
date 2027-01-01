/** One Escape must dismiss exactly one overlay: the topmost one the user sees.
 * App-owned panels (Modal, Drawer) register while open and share a single
 * window listener, so a Modal rendered inside a Drawer no longer closes both
 * layers at once. Radix popovers and menus keep their own dismissal handling. */
type DismissHandler = () => void;

const dismissHandlers: DismissHandler[] = [];
let listening = false;

const handleKeyDown = (event: KeyboardEvent) => {
  if (event.key !== "Escape" || event.defaultPrevented) {
    return;
  }

  dismissHandlers.at(-1)?.();
};

const stopListening = () => {
  if (!listening) {
    return;
  }
  listening = false;
  window.removeEventListener("keydown", handleKeyDown);
};

const startListening = () => {
  if (listening) {
    return;
  }
  listening = true;
  window.addEventListener("keydown", handleKeyDown);
};

/** Registers an open overlay as the current Escape target. The returned cleanup
 * unregisters it; the last registered handler is always the one dismissed. */
export const registerEscapeDismiss = (dismiss: DismissHandler) => {
  startListening();
  dismissHandlers.push(dismiss);

  return () => {
    const index = dismissHandlers.lastIndexOf(dismiss);
    if (index !== -1) {
      dismissHandlers.splice(index, 1);
    }
    if (dismissHandlers.length === 0) {
      stopListening();
    }
  };
};
