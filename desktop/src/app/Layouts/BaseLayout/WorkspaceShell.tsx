import type { ReactNode } from "react";
import Sidebar from "../Sidebar";

/**
 * Presentation-only workspace geometry. The grid owns the context sidebar
 * width; its children fill their assigned tracks. Runtime ownership stays
 * above the visible workspaces in ChatApplicationStateBoundary.
 */
export function WorkspaceShell({
  sidebarHeader,
  sidebarContent,
  mainContent,
  shellClassName,
  contentClassName,
}: {
  sidebarHeader?: ReactNode;
  sidebarContent: ReactNode;
  mainContent: ReactNode;
  shellClassName?: string;
  contentClassName?: string;
}) {
  return (
    <div className="grid h-full min-h-0 w-full min-w-0 grid-cols-[var(--mira-context-sidebar-width)_minmax(0,1fr)]">
      <Sidebar header={sidebarHeader}>{sidebarContent}</Sidebar>
      <main
        className={`flex h-full w-full min-w-0 flex-col overflow-hidden px-0 ${
          shellClassName ?? "rounded-tl-[14px] rounded-bl-[24px] border-l border-border/70 bg-surface-primary"
        }`}
      >
        <section className="flex min-h-0 flex-1">
          <div className={`flex min-h-0 min-w-0 flex-1 ${contentClassName ?? ""}`}>
            {mainContent}
          </div>
        </section>
      </main>
    </div>
  );
}
