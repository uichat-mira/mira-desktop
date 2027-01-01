"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isDesktopShell, onScheduleOpen, type ScheduleTarget } from "@/shared/platform/desktopRuntime";
import { message } from "@/shared/ui/Message";
import i18n from "@/shared/i18n";
import { createLocalWorkbenchRecovery, localWorkbenchAccountKey } from "@/app/workbench/recovery";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/app/providers/AuthProvider";
import { onScheduleProposal, type ProposalTarget } from "@/features/schedules/proposal-events";
import { AppChatRuntimeProvider, useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { ChatWorkbenchScopeBinding } from "@/features/chat/core/ChatWorkbenchScopeBinding";
import { AppNavigationRail } from "@/app/Layouts/AppNavigationRail";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";
import { TeamReportsProvider } from "@/features/chat/team/BackgroundTeams";
import { TeamRegistration } from "@/features/chat/team/TeamSurface";
import { TrajectoryRegistration } from "@/features/trajectory/TrajectorySurface";
import { UserTerminalRegistration } from "@/features/user-terminal/UserTerminalSurface";
import { WorkspaceFilesRegistration } from "@/features/workspace-files/WorkspaceFilesSurface";
import { BrowserWorkbenchRegistration } from "@/features/browser/workbench/BrowserWorkbenchSurface";
import { BrowserWorkbenchNativeProvider } from "@/features/browser/workbench/BrowserWorkbenchNativeProvider";

import type { ScheduleRouteContext, ScheduleRequest } from "@/features/schedules/ScheduleWorkspace";

function RuntimeRail({onSchedules}: {onSchedules?: () => void}) {
  const temporary = useChatRuntimeSelector(state =>
    state.threads.some(thread => thread.id === state.activeThreadId && thread.metadata?.temporary));
  return <AppNavigationRail onSchedules={onSchedules} temporary={temporary} />;
}

// ChatApplicationStateBoundary keeps one UChat runtime for the authenticated
// user while child workspace routes mount and unmount their visible surfaces.
export function ChatApplicationStateBoundary() {
  const { session } = useAuth();
  // A new login, even A → B → A, must not reopen an earlier response.
  const scope = useMemo(() => Symbol(), [session?.token, session?.user.id]);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const serial = useRef(0);
  const [schedules, setSchedules] = useState<ScheduleRequest & { scope: symbol }>();
  const closeSchedules = useCallback(() => setSchedules(undefined), []);
  const openSchedules = useCallback((request: { target?: ScheduleTarget; recent?: boolean; proposal?: ProposalTarget } = {}) => {
    setSchedules({ ...request, scope, serial: ++serial.current });
    void navigate("/schedules");
  }, [scope, navigate]);
  useEffect(() => {
    if (session && isDesktopShell()) return onScheduleProposal(proposal => openSchedules({ proposal }));
  }, [session, openSchedules]);
  useEffect(() => {
    if (session) return onScheduleOpen(target => openSchedules("view" in target ? { recent: true } : { target }));
  }, [session, openSchedules]);
  // The preload may deliver a queued target synchronously before navigation commits.
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current === "/schedules" && pathname !== "/schedules") closeSchedules();
    previousPath.current = pathname;
  }, [pathname, closeSchedules]);
  const staleSchedules = !!schedules && schedules.scope !== scope;
  useEffect(() => {
    if (!staleSchedules) return;
    closeSchedules();
    if (pathname === "/schedules") void navigate("/chat", { replace: true });
  }, [staleSchedules, pathname, navigate, closeSchedules]);

  const accountKey = session ? localWorkbenchAccountKey(session.token) : null;
  const scheduleContext: ScheduleRouteContext = {
    request: staleSchedules ? undefined : schedules,
    stale: staleSchedules,
    accountKey: String(session?.user.id ?? "") + "/" + (accountKey ?? ""),
    close: closeSchedules,
  };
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
    <AppChatRuntimeProvider sessionKey={session.user.id}>
    <div className="flex h-full min-h-0 w-full overflow-hidden bg-surface-secondary">
      <RuntimeRail onSchedules={isDesktopShell() ? () => openSchedules() : undefined} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorkbenchApplicationStateProvider sessionKey={accountKey ?? session.user.id} recovery={recovery}>
          <TeamReportsProvider account={scheduleContext.accountKey} visible={pathname === "/chat"}>
          <BrowserWorkbenchNativeProvider>
            <BrowserWorkbenchRegistration />
            <WorkspaceFilesRegistration />
            <UserTerminalRegistration />
            <TrajectoryRegistration />
            <TeamRegistration userId={session.user.id} />
              <ChatWorkbenchScopeBinding />
              <Outlet context={scheduleContext} />
          </BrowserWorkbenchNativeProvider>
          </TeamReportsProvider>
        </WorkbenchApplicationStateProvider>
      </div>
    </div>
    </AppChatRuntimeProvider>
  );
}
