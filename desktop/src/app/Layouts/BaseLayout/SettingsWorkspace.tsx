"use client";

import { Outlet } from "react-router-dom";
import { SettingsNavigation } from "./SettingsNavigation";
import { WorkspaceShell } from "./WorkspaceShell";

function SettingsContent() {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-surface-secondary">
      <Outlet />
    </div>
  );
}

/**
 * Settings workspace is intentionally runtime-free. It only renders settings
 * routes. The Chat view may unmount; the authenticated application-scoped
 * UChat runtime remains mounted above both workspaces.
 */
export function SettingsWorkspace({ visible }: { visible: boolean }) {
  if (!visible) {
    return null;
  }

  return (
    <div className="flex min-h-0 flex-1">
      <WorkspaceShell
        sidebarContent={<SettingsNavigation />}
        mainContent={<SettingsContent />}
        shellClassName="rounded-tl-[14px] rounded-bl-[28px] border-x border-b border-border/70 bg-surface-secondary"
        contentClassName="px-3 sm:px-4 lg:px-5 xl:px-6"
      />
    </div>
  );
}
