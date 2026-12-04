"use client";

import { Outlet } from "react-router-dom";
import { useAuth } from "@/app/providers/AuthProvider";
import { AppChatRuntimeProvider } from "@/features/chat/core/runtime";
import { ChatWorkbenchScopeBinding } from "@/features/chat/core/ChatWorkbenchScopeBinding";
import { AppNavigationRail } from "@/app/Layouts/AppNavigationRail";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";
import { BrowserWorkbenchRegistration } from "@/features/browser/workbench/BrowserWorkbenchSurface";
import { BrowserWorkbenchNativeProvider } from "@/features/browser/workbench/BrowserWorkbenchNativeProvider";

// ChatApplicationStateBoundary keeps one UChat runtime for the authenticated
// user while child workspace routes mount and unmount their visible surfaces.
export function ChatApplicationStateBoundary() {
  const { session } = useAuth();

  if (!session) {
    return <Outlet />;
  }

  return (
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface-secondary">
      <AppNavigationRail />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkbenchApplicationStateProvider sessionKey={session.user.id}>
          <BrowserWorkbenchNativeProvider>
            <BrowserWorkbenchRegistration />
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
