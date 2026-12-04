import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
} from "react";
import type {
  BrowserPresentation,
  BrowserViewportBounds,
} from "@/features/browser/core/presentation";

type BrowserViewportPresentation = Pick<
  BrowserPresentation,
  "present" | "hide"
>;

export function browserViewportBoundsFromRect(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
): BrowserViewportBounds | null {
  const x = Math.round(rect.left);
  const y = Math.round(rect.top);
  const width = Math.round(rect.width);
  const height = Math.round(rect.height);

  if (x < 0 || y < 0 || width <= 0 || height <= 0) {
    return null;
  }

  return { x, y, width, height };
}

export function BrowserNativeViewport({
  presentation,
  className,
  ...props
}: {
  presentation: BrowserViewportPresentation;
} & Omit<HTMLAttributes<HTMLDivElement>, "children">) {
  const ref = useRef<HTMLDivElement | null>(null);

  const measure = useCallback(() => {
    const node = ref.current;
    if (!node) return;

    const bounds = browserViewportBoundsFromRect(node.getBoundingClientRect());
    if (bounds) {
      presentation.present(bounds);
    } else {
      presentation.hide();
    }
  }, [presentation]);

  useLayoutEffect(() => {
    measure();
  });

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    let animationFrame = 0;
    const scheduleMeasure = () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      animationFrame = requestAnimationFrame(() => {
        animationFrame = 0;
        measure();
      });
    };

    const resizeObserver =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(scheduleMeasure)
        : null;
    resizeObserver?.observe(node);

    window.addEventListener("resize", scheduleMeasure);
    window.addEventListener("scroll", scheduleMeasure, true);
    document.addEventListener("transitionrun", scheduleMeasure, true);
    document.addEventListener("transitionend", scheduleMeasure, true);

    scheduleMeasure();

    return () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      window.removeEventListener("scroll", scheduleMeasure, true);
      document.removeEventListener("transitionrun", scheduleMeasure, true);
      document.removeEventListener("transitionend", scheduleMeasure, true);
      presentation.hide();
    };
  }, [measure, presentation]);

  return (
    <div
      {...props}
      ref={ref}
      className={className ?? "h-full min-h-0 w-full overflow-hidden"}
      data-browser-native-viewport=""
    />
  );
}
