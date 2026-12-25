"use client";

import { useMemo } from "react";
import { message } from "@/shared/ui/Message";
import i18n from "@/shared/i18n";
import { createLocalWorkbenchRecovery, localWorkbenchAccountKey } from "@/app/workbench/recovery";
import { Outlet } from "react-router-dom";
import { useAuth } from "@/app/providers/AuthProvider";
import { AppChatRuntimeProvider } from "@/features/chat/core/runtime";
import { ChatWorkbenchScopeBinding } from "@/features/chat/core/ChatWorkbenchScopeBinding";
import { AppNavigationRail } from "@/app/Layouts/AppNavigationRail";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";
import { TrajectoryRegistration } from "@/features/trajectory/TrajectorySurface";
import { UserTerminalRegistration } from "@/features/user-terminal/UserTerminalSurface";
import { WorkspaceFilesRegistration } from "@/features/workspace-files/WorkspaceFilesSurface";
import { BrowserWorkbenchRegistration } from "@/features/browser/workbench/BrowserWorkbenchSurface";
import { BrowserWorkbenchNativeProvider } from "@/features/browser/workbench/BrowserWorkbenchNativeProvider";

// ChatApplicationStateBoundary keeps one UChat runtime for the authenticated
// user while child workspace routes mount and unmount their visible surfaces.
export function ChatApplicationStateBoundary() {
  const { session } = useAuth();
  const accountKey = session ? localWorkbenchAccountKey(session.token) : null;
  const recovery = useMemo(() => {
    if (!accountKey) return undefined;
    let reported = false;
    return createLocalWorkbenchRecovery(globalThis.localStorage, accountKey,
      (id) => id.startsWith("chat:thread:") && id.length > "chat:thread:".length,
      (error) => {
        console.error("[Workbench recovery]", error);
        if (!reported) {
          reported = true;
          message.warning(i18n.t("app.workbench.recoveryFailed"), 6);
        }
      });
  }, [accountKey]);

  if (!session) {
    return <Outlet />;
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface-secondary">
      <AppNavigationRail />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkbenchApplicationStateProvider sessionKey={accountKey ?? session.user.id} recovery={recovery}>
          <BrowserWorkbenchNativeProvider>
            <BrowserWorkbenchRegistration />
            <WorkspaceFilesRegistration />
            <UserTerminalRegistration />
            <TrajectoryRegistration />
            <AppChatRuntimeProvider sessionKey={session.user.id}>
              <ChatWorkbenchScopeBinding />
              <Outlet />
            </AppChatRuntimeProvider>
          </BrowserWorkbenchNativeProvider>
        </WorkbenchApplicationStateProvider>
      </div>
    </div>
  );
}
