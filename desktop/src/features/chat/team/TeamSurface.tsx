import { lazy, Suspense, useEffect } from "react";
import { UsersRound } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  useWorkbenchRuntime,
  useWorkbenchSelector,
} from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { TrajectoryActivityAction } from "@/features/trajectory/navigation";
import { activityTarget } from "@/features/trajectory/identity";
import type { ChatMessage } from "@/shared/uchat/core";
import type { ActivityAnchor } from "@/shared/uchat/ui/durableActivityPresentation";
import i18n from "@/shared/i18n";
import { nativeKey } from "./members";

export const TEAM_ID = "agent-team";
export const TEAM_TAB = "agent-team:current";
const Panel = lazy(() => import("./TeamPanel"));
export function registerTeam(runtime: WorkbenchRuntime, userId: number) {
  const icon = <UsersRound size={16} aria-hidden="true" />;
  const title = () => i18n.t("app.workbench.agentTeam.title");
  return runtime.registerSurface({
    id: TEAM_ID,
    kind: TEAM_ID,
    icon,
    title,
    keepAlive: true,
    entry: {
      title: title(),
      description: i18n.t("app.workbench.agentTeam.entry"),
      instanceId: TEAM_TAB,
      icon,
    },
    recovery: {
      capture: () => null,
      restore: (value) => (value === null ? {} : null),
    },
    create: (context) => (
      <Suspense fallback={null}>
        <Panel
          key={context.owner.occurrenceId}
          context={context}
          userId={userId}
        />
      </Suspense>
    ),
  });
}
export function TeamRegistration({ userId }: { userId: number }) {
  const runtime = useWorkbenchRuntime();
  useEffect(() => registerTeam(runtime, userId), [runtime, userId]);
  return null;
}
export function openTeam(runtime: WorkbenchRuntime, member?: string) {
  runtime.openSurface(TEAM_ID, { instanceId: TEAM_TAB });
  if (member) {
    const state = runtime.store.getState();
    runtime.updateSurfaceMetadata(
      {
        sessionId: state.activeSessionId,
        instanceId: TEAM_TAB,
        occurrenceId: state.instances[TEAM_TAB].occurrenceId,
      },
      { resourceAddress: member },
    );
  }
}
export function TeamButton({
  member,
  threadId,
}: {
  member?: string;
  threadId?: string;
}) {
  const { t } = useTranslation();
  const runtime = useWorkbenchRuntime();
  const visible = useWorkbenchSelector(
    (s) => s.auxiliaryVisible && s.auxiliaryGroup.activeSurfaceId === TEAM_TAB,
  );
  const ready = useWorkbenchSelector((s) =>
    s.registeredDefinitionIds.includes(TEAM_ID),
  );
  const label = t("app.workbench.agentTeam.title");
  if (!ready) return null;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-expanded={visible}
      className="mira-window-no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-text-secondary hover:bg-surface-primary/70 aria-expanded:bg-primary/10 aria-expanded:text-primary"
      onClick={() => {
        if (
          threadId &&
          runtime.getActiveSessionId() !==
            chatWorkbenchThreadSessionId(threadId)
        )
          return;
        if (!member && visible) runtime.setAuxiliaryVisible(false);
        else openTeam(runtime, member);
      }}
    >
      <UsersRound size={16} />
    </button>
  );
}
export function TeamActivityAction(props: {
  message: ChatMessage;
  activity: ActivityAnchor;
}) {
  const { message, activity } = props;
  return (
    <>
      {activity.kind === "child" && activityTarget(message, activity) && (
        <TeamButton
          member={nativeKey(message, activity)}
          threadId={message.threadId}
        />
      )}
      <TrajectoryActivityAction {...props} />
    </>
  );
}
