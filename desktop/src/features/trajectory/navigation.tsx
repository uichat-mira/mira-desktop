import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Activity } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntimeState } from "@/app/workbench/types";
import { useChatRuntime, useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { receiveChatMessageFocus } from "@/features/chat/core/message-focus";
import { activateExistingChatWorkbenchSession, chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { message as notice } from "@/shared/ui/Message";
import type { ChatMessage, ChatThread } from "@/shared/uchat/core";
import type { ActivityAnchor } from "@/shared/uchat/ui/durableActivityPresentation";
import type { UChatMessageFocus } from "@/shared/uchat/ui/UChatThreadView";
import type { TrajectoryBinding, TrajectoryRow } from "@ui-chat-mira/core/trajectory";
import { activityTarget, chatLocation, messageBinding, sameBinding, type ChatLocation, type TrajectoryTarget } from "./identity";

export const TRAJECTORY_ID = "trajectory";
export const TRAJECTORY_INSTANCE_ID = "trajectory:thread";
type ChatIntent = UChatMessageFocus & (TrajectoryBinding | {userMessageId: string});
type Navigation = {
  available:boolean;
  target?: TrajectoryTarget;
  focus?: ChatIntent;
  open: (message:ChatMessage, activity:ActivityAnchor)=>void;
  locate: (binding:TrajectoryBinding,row:TrajectoryRow)=>void;
  locationKind: (binding:TrajectoryBinding,row:TrajectoryRow)=>"activity"|"message"|undefined;
  locateSource: (threadId:string, userMessageId:string, signal:AbortSignal)=>Promise<boolean | undefined>;
  cancelLocate: ()=>void;
  browse: ()=>void;
};
const Context = createContext<Navigation | null>(null);
export const useTrajectoryNavigation = () => useContext(Context);

function visibleTrajectory(state: WorkbenchRuntimeState, threadId: string | null) {
  if (threadId && state.activeSessionId === chatWorkbenchThreadSessionId(threadId) &&
      state.auxiliaryVisible && state.auxiliaryGroup.activeSurfaceId === TRAJECTORY_INSTANCE_ID) {
    return state.instances[TRAJECTORY_INSTANCE_ID]?.occurrenceId;
  }
}

/** Transient intent belongs to the visible ChatWorkspace, not the runtime,
 * recovery store or another account. Workbench keeps owning tab identity. */
export function TrajectoryNavigationProvider({children}:{children:ReactNode}) {
  const {t} = useTranslation();
  const workbench=useWorkbenchRuntime(), chat=useChatRuntime();
  const threadId=useChatRuntimeSelector(state=>state.activeThreadId);
  const available=useWorkbenchSelector(state=>state.registeredDefinitionIds.includes(TRAJECTORY_ID));
  const shown = useWorkbenchSelector(state => visibleTrajectory(state, threadId));
  const olderCount = useChatRuntimeSelector(state => shown
    ? state.threads.find(thread => thread.id === threadId)?.history?.olderCount ?? 0 : 0);
  const pending = useRef<() => void>();
  const cancelLocate = useCallback(() => pending.current?.(), []);
  useLayoutEffect(() => cancelLocate, [cancelLocate, chat.store, workbench]);
  const [target,setTarget]=useState<TrajectoryTarget>();
  const [focus,setFocus]=useState<ChatIntent>();
  const sequence=useRef(0);
  useLayoutEffect(() => receiveChatMessageFocus(chat, intent => {
    const state = chat.store.getState();
    if (state.activeThreadId !== intent.threadId) return;
    const thread = state.threads.find(item => item.id === intent.threadId);
    if ("userMessageId" in intent) {
      if (!thread?.messages.some(m => m.role === "user" && m.id === intent.userMessageId && m.threadId === intent.threadId)) return;
      cancelLocate();
      setTarget(undefined);
      setFocus({ ...intent, messageId: intent.userMessageId, requestId: ++sequence.current });
      return;
    }
    const message = thread?.messages.find(item => item.id === intent.assistantMessageId);
    const binding = message && messageBinding(message);
    if (!binding || !sameBinding(binding, intent)) return;
    cancelLocate();
    setTarget(undefined);
    setFocus({ ...intent, messageId: intent.assistantMessageId, requestId: ++sequence.current });
  }), [chat, cancelLocate]);
  useEffect(()=>{
    setTarget(previous=>previous?.threadId===threadId && shown?previous:undefined);
    setFocus(previous=>previous?.threadId===threadId?previous:undefined);
  },[threadId,shown]);
  const currentMessage = (binding: TrajectoryBinding): ChatMessage | "older" | undefined => {
    const state = chat.store.getState();
    if (state.activeThreadId !== binding.threadId || workbench.getActiveSessionId() !== chatWorkbenchThreadSessionId(binding.threadId)) return;
    const thread = state.threads.find(thread => thread.id === binding.threadId);
    const message = thread?.messages.find(item => item.id === binding.assistantMessageId);
    if (!message) return (thread?.history?.olderCount ?? 0) > 0 ? "older" : undefined;
    // A conflicting run must never trigger a search through older pages.
    const owner = messageBinding(message);
    if (owner && sameBinding(owner, binding)) return message;
  };
  const locationFor = (binding: TrajectoryBinding, row: TrajectoryRow): ChatLocation | "older" | undefined => {
    const current = currentMessage(binding);
    return current && current !== "older" ? chatLocation(current, binding, row) : current;
  };
  const unavailable=()=>notice.warning(t("app.workbench.trajectory.targetUnavailable"));
  return <Context.Provider value={{
    available,
    target: target?.threadId===threadId && shown?target:undefined,
    focus:focus?.threadId===threadId?focus:undefined,
    cancelLocate,
    browse() {
      cancelLocate();
      setTarget(undefined);
    },
    open(source,activity){
      cancelLocate();
      const binding = messageBinding(source), current = binding && currentMessage(binding);
      const next = current && current !== "older" && activityTarget(current, activity);
      if(!next||!workbench.getSurfaceDefinition(TRAJECTORY_ID)){unavailable();return;}
      workbench.openSurface(TRAJECTORY_ID,{instanceId:TRAJECTORY_INSTANCE_ID});
      setTarget({...next,requestId:++sequence.current});
    },
    locationKind(binding,row){
      const location = locationFor(binding, row);
      if (location === "older") return olderCount > 0 ? "activity" : undefined;
      return location ? (location.activityId || location.textId ? "activity" : "message") : undefined;
    },
    async locateSource(sourceThread, userMessageId, signal) {
      if (!threadId || signal.aborted || chat.getState().activeThreadId !== threadId) return;
      cancelLocate();
      const initialSession = workbench.getActiveSessionId();
      const invalidate = () => {
        if (chat.getState().activeThreadId !== threadId ||
            workbench.getActiveSessionId() !== initialSession) stop();
      };
      const offChat = chat.store.subscribe(invalidate);
      const offWorkbench = workbench.store.subscribe(invalidate);
      const stop = () => {
        offChat();
        offWorkbench();
        signal.removeEventListener("abort", stop);
        if (pending.current === stop) pending.current = undefined;
      };
      pending.current = stop;
      signal.addEventListener("abort", stop, { once: true });
      // Resolve the original user row before leaving the current conversation.
      // A stale source or a late page must never hijack a newer selection.
      try {
        let thread: ChatThread | null = await chat.refreshThread(sourceThread);
        while (thread && pending.current === stop) {
          const source = thread.messages.find(item => item.id === userMessageId);
          if (source) {
            if (source.role !== "user" || source.threadId !== sourceThread) return false;
            stop();
            await chat.selectThread(sourceThread);
            if (chat.getState().activeThreadId !== sourceThread) return;
            const currentSession = workbench.getActiveSessionId();
            if (currentSession !== initialSession && currentSession !== chatWorkbenchThreadSessionId(sourceThread)) return;
            activateExistingChatWorkbenchSession(workbench, sourceThread);
            workbench.setAuxiliaryVisible(false);
            setTarget(undefined);
            setFocus({threadId:sourceThread, userMessageId, messageId:userMessageId, requestId:++sequence.current});
            return true;
          }
          if (!thread.history?.olderCount || !(await chat.loadOlderMessages(sourceThread))) break;
          thread = chat.getThread(sourceThread);
        }
        // Superseded navigation is different from an unavailable original.
        if (pending.current !== stop) return;
        if (chat.getThread(sourceThread)?.history?.status === "error") throw new Error("History unavailable");
        return false;
      } catch (error) {
        if (pending.current === stop) throw error;
      } finally {
        if (pending.current === stop) stop();
      }
    },
    async locate(binding, row) {
      cancelLocate();
      let location = locationFor(binding, row);
      if (location === "older") {
        const current = () => chat.store.getState().activeThreadId === binding.threadId &&
          visibleTrajectory(workbench.store.getState(), binding.threadId) === shown;
        if (!shown || !current()) return;
        // Observe switches even when React batches A → B → A. Cancel only this
        // intent: another reader may be using the same history request.
        const invalidate = () => { if (!current()) stop(); };
        const offChat = chat.store.subscribe(invalidate);
        const offWorkbench = workbench.store.subscribe(invalidate);
        const stop = () => {
          offChat();
          offWorkbench();
          pending.current = undefined;
        };
        pending.current = stop;
        try {
          while (location === "older") {
            const loaded = await chat.loadOlderMessages(binding.threadId);
            if (pending.current !== stop) return;
            location = loaded ? locationFor(binding, row) : undefined;
          }
        } catch {
          if (pending.current !== stop) return;
          location = undefined;
        } finally {
          if (pending.current === stop) stop();
        }
      }
      if(!location){unavailable();return;}
      // Reveal Chat even if the existing Workbench is maximized; keep the
      // tab alive for reopening. This is presentation only, never cancellation.
      workbench.setAuxiliaryVisible(false);
      setTarget(undefined);
      setFocus({...binding,...location,requestId:++sequence.current});
    }
  }}>{children}</Context.Provider>;
}

export function TrajectoryActivityAction({message,activity}:{message:ChatMessage;activity:ActivityAnchor}) {
  const navigation=useTrajectoryNavigation();
  const {t}=useTranslation();
  if(!navigation?.available||!messageBinding(message))return null;
  return <button type="button" aria-label={t("app.workbench.trajectory.openActivity")} title={t("app.workbench.trajectory.openActivity")}
    onClick={()=>navigation.open(message,activity)}
    className="inline-flex size-7 shrink-0 items-center justify-center rounded-ui-control text-text-tertiary hover:bg-surface-secondary hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
    <Activity className="size-3.5" aria-hidden="true"/>
  </button>;
}
