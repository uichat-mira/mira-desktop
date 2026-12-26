"use client";

import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link, Outlet } from "react-router-dom";
import { SettingsNavigation } from "./SettingsNavigation";
import { WorkspaceShell } from "./WorkspaceShell";

function SettingsHeader() {
  const { t } = useTranslation();
  const back = t("common.actions.backToChat");

  return (
    <>
      <Link
        to="/chat"
        aria-label={back}
        title={back}
        className="mira-window-no-drag mr-2 inline-flex h-8 w-8 items-center justify-center rounded-ui-control text-text-secondary transition-colors hover:bg-surface-soft hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        <ArrowLeft aria-hidden="true" size={18} />
      </Link>
      <span className="truncate font-serif text-base font-semibold text-text-primary">
        {t("app.navigation.settings")}
      </span>
    </>
  );
}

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
    <div className="flex min-h-0 flex-1 [--mira-context-sidebar-width:208px]">
      <WorkspaceShell
        sidebarHeader={<SettingsHeader />}
        sidebarContent={<SettingsNavigation />}
        mainContent={<SettingsContent />}
        shellClassName="rounded-tl-[14px] rounded-bl-[28px] border-x border-b border-border/70 bg-surface-secondary"
        contentClassName="px-3 sm:px-4 lg:px-5 xl:px-6"
      />
    </div>
  );
}
