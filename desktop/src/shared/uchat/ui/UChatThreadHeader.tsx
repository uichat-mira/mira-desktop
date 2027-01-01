import type { ReactNode } from "react";

// UChatThreadHeader renders the sticky title bar for the shared chat thread UI.
// The outer row owns window drag geometry; app-owned interactive controls live
// inside the explicit no-drag corner seat.
export function UChatThreadHeader({
  title,
  corner,
}: {
  title: string;
  corner?: ReactNode;
}) {
  return (
    <div className="mira-window-workspace-header-region absolute inset-x-0 top-0 z-20 border-b border-border/70 bg-surface-secondary">
      <div className="flex h-[var(--mira-workspace-header-height)] w-full items-center px-4 sm:px-6 lg:px-8 xl:px-10">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-text-primary">
            {title}
          </div>
        </div>
        {corner ? (
          <div
            className="mira-window-no-drag ml-3 flex h-full shrink-0 items-center"
            data-uchat-thread-header-corner
          >
            {corner}
          </div>
        ) : null}
      </div>
    </div>
  );
}
