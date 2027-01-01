import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { IconButton } from "./Button";
import { registerEscapeDismiss } from "./overlayDismiss";

type DrawerWidth = number | string;

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  header?: React.ReactNode;
  footer?: React.ReactNode;
  width?: DrawerWidth;
  closeLabel?: string;
  closeMaskLabel?: string;
  bodyClassName?: string;
  panelClassName?: string;
  showCloseButton?: boolean;
  /** Escape dismisses the drawer unless a caller opts out (e.g. a blocking step). */
  enableEscapeClose?: boolean;
}

const exitDurationMs = 280;
const enterFrameDelayMs = 32;

const resolveWidth = (width: DrawerWidth) =>
  typeof width === "number" ? `${width}px` : width;

function Drawer({
  open,
  onClose,
  children,
  header,
  footer,
  width = 560,
  closeLabel,
  closeMaskLabel,
  bodyClassName = "",
  panelClassName = "",
  showCloseButton = true,
  enableEscapeClose = true,
}: DrawerProps) {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(open);
  const panelRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open || !enableEscapeClose) {
      return;
    }
    // Registered once per open state so a parent re-render cannot move this
    // layer above a Modal that opened later.
    return registerEscapeDismiss(() => onCloseRef.current());
  }, [enableEscapeClose, open]);

  // Leaving the drawer returns focus to whatever opened it, including unmount.
  useEffect(() => {
    if (!open) {
      return;
    }

    previousFocusRef.current = document.activeElement as HTMLElement | null;

    return () => {
      previousFocusRef.current?.focus?.({ preventScroll: true });
      previousFocusRef.current = null;
    };
  }, [open]);

  // Entering moves focus into the panel once the portal contents exist; there is
  // no focus trap yet, so this only guarantees a keyboard entry point.
  useEffect(() => {
    if (!open || !mounted) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const panel = panelRef.current;
      // Content that focuses itself on mount (search fields, PIN inputs) keeps
      // the focus; the panel is only the fallback keyboard entry point.
      if (!panel || panel.contains(document.activeElement)) {
        return;
      }
      panel.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [mounted, open]);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const timer = window.setTimeout(() => {
        setVisible(true);
      }, enterFrameDelayMs);

      return () => window.clearTimeout(timer);
    }

    setVisible(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, exitDurationMs);

    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!mounted) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mounted]);

  if (!mounted) {
    return null;
  }

  return createPortal(
    <div data-native-surface-occluder="" className="fixed inset-0 z-[90]">
      <button
        type="button"
        aria-label={closeMaskLabel ?? closeLabel ?? "Close drawer"}
        className={`absolute inset-0 transition-[opacity,backdrop-filter] duration-300 ease-out ${
          visible
            ? "bg-[linear-gradient(90deg,rgba(15,23,42,0.06)_0%,rgba(15,23,42,0.28)_40%,rgba(15,23,42,0.5)_100%)] opacity-100 backdrop-blur-[1px]"
            : "opacity-0 backdrop-blur-0"
        }`}
        onClick={onClose}
      />
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={header ? titleId : undefined}
        aria-label={header ? undefined : closeLabel ?? "Close"}
        tabIndex={-1}
        className={`absolute right-0 top-0 flex h-full w-full max-w-full flex-col border-l border-border bg-surface-primary shadow-shadow-xl will-change-transform transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] ${
          visible ? "translate-x-0 opacity-100" : "translate-x-10 opacity-0"
        } focus:outline-none ${panelClassName}`}
        style={{ width: resolveWidth(width) }}
      >
        {header || showCloseButton ? (
          <header className="flex items-start justify-between gap-3 border-b border-border px-4 py-3.5">
            <div id={titleId} className="min-w-0 flex-1">{header}</div>
            {showCloseButton ? (
              <IconButton
                ariaLabel={closeLabel ?? "Close"}
                onClick={onClose}
              >
                <X className="h-4 w-4" />
              </IconButton>
            ) : null}
          </header>
        ) : null}

        <div
          className={`stable-scrollbar min-h-0 flex-1 overflow-y-auto px-4 py-4 ${bodyClassName}`}
        >
          {children}
        </div>

        {footer ? (
          <footer className="flex items-center justify-end gap-2 border-t border-border px-4 py-3">
            {footer}
          </footer>
        ) : null}
      </aside>
    </div>,
    document.body,
  );
}

export default Drawer;
