import { Navigate, useOutletContext } from "react-router-dom";
import { isDesktopShell, type ScheduleTarget } from "@/shared/platform/desktopRuntime";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";
import ScheduleManager from "./ScheduleManager";
import type { ProposalTarget } from "./proposal-events";

export type ScheduleRequest = {
  serial: number;
  target?: ScheduleTarget;
  recent?: boolean;
  proposal?: ProposalTarget;
};

export type ScheduleRouteContext = {
  request?: ScheduleRequest;
  stale: boolean;
  accountKey: string;
  close: () => void;
};

export default function ScheduleWorkspace() {
  const { request, stale, accountKey, close } = useOutletContext<ScheduleRouteContext>();
  if (stale) return null;
  if (!isDesktopShell()) return <Navigate to="/chat" replace />;
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface-primary">
      <WindowChromeRegion className="w-full bg-surface-primary" />
      <ScheduleManager
        key={accountKey + "/" + (request?.serial ?? "list")}
        accountKey={accountKey}
        proposal={request?.proposal}
        recent={request?.recent}
        target={request?.target}
        onClose={close}
      />
    </main>
  );
}
