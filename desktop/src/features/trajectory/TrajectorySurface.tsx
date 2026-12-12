import { useEffect } from "react";
import { Activity } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/shared/i18n";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceContext } from "@/app/workbench/types";
import { isDesktopShell } from "@/shared/platform/desktopRuntime";
import { useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { TrajectoryView } from "./TrajectoryView";
import { TRAJECTORY_ID, TRAJECTORY_INSTANCE_ID, useTrajectoryNavigation } from "./navigation";
import { messageBinding, sameBinding } from "./identity";
export { TRAJECTORY_ID } from "./navigation";

const prefix = chatWorkbenchThreadSessionId("");
const key = "app.workbench.trajectory.";

function TrajectorySurface({ context }: { context: WorkbenchSurfaceContext }) {
  const { t } = useTranslation();
  const visible = useWorkbenchSelector(state => state.auxiliaryVisible);
  const sessionId = context.owner.sessionId;
  const threadId = sessionId.startsWith(prefix) ? sessionId.slice(prefix.length) : "";
  const navigation=useTrajectoryNavigation();
  const target=navigation?.target?.threadId===threadId?navigation.target:undefined;
  const targetStatus=useChatRuntimeSelector(state=>{
    if(!target)return undefined;
    const message=state.threads.find(item=>item.id===threadId)?.messages.find(item=>item.id===target.assistantMessageId);
    const binding=message&&messageBinding(message);
    return binding&&sameBinding(binding,target)?binding.status:undefined;
  });
  // Only change the run-list request when the thread's message identity or
  // run lifecycle changes, not on every streamed text delta.
  const revision = useChatRuntimeSelector(state => {
    const thread = state.threads.find(item => item.id === threadId);
    return (state.runStatuses[threadId]?.type ?? "") + ":" + (thread?.messages.at(-1)?.id ?? "");
  });
  if (!threadId) return <div className="p-5 text-center text-sm text-text-secondary">{t(key + "noThread")}</div>;
  if (!visible || !context.active) return null;
  return <TrajectoryView key={context.owner.occurrenceId + ":" + threadId + ":" + (target?.requestId??"browse")} threadId={threadId} threadRevision={revision}
    target={target} targetStatus={targetStatus} onBrowse={navigation?.browse}/>;
}

export function registerTrajectory(runtime: WorkbenchRuntime, native = isDesktopShell()) {
  if (!native) return () => {};
  const icon = <Activity className="h-4 w-4" aria-hidden="true"/>;
  return runtime.registerSurface({
    id: TRAJECTORY_ID, kind: TRAJECTORY_ID, icon, title: () => i18n.t(key + "title"),
    entry: { title: i18n.t(key + "title"), description: i18n.t(key + "entry"), icon, instanceId: TRAJECTORY_INSTANCE_ID },
    recovery: { capture: () => null, restore: checkpoint => checkpoint === null ? {} : null },
    create: context => <TrajectorySurface context={context}/>,
  });
}

export function TrajectoryRegistration() {
  const runtime = useWorkbenchRuntime();
  useEffect(() => registerTrajectory(runtime), [runtime]);
  return null;
}
