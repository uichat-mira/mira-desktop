"use client";

import { ChatWorkspacesProvider } from "@/features/chat/components/ChatWorkspacesProvider";
import UChatThread from "@/features/chat/components/UChatThread";
import { UChatThreadListSidebar } from "@/features/chat/components/UChatThreadListSidebar";
import { WorkspaceShell } from "./WorkspaceShell";
import { TrajectoryNavigationProvider } from "@/features/trajectory/navigation";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";

/**
 * Chat workspace owns only the visible chat surface. The application-scoped
 * UChat runtime is mounted above the authenticated workspace routes.
 */
export function ChatWorkspace({ visible }: { visible: boolean }) {
  if (!visible) {
    return null;
  }

  return (
    <ChatWorkspacesProvider>
      <div className="flex min-h-0 flex-1">
        <WorkspaceShell
          sidebarContent={<UChatThreadListSidebar />}
          mainContent={
            <TrajectoryNavigationProvider>
              <WorkbenchSurfaceHost primary={<UChatThread />} />
            </TrajectoryNavigationProvider>
          }
        />
      </div>
    </ChatWorkspacesProvider>
  );
}
