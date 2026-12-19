import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Activity } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import { useChatRuntime, useChatRuntimeSelector } from "@/features/chat/core/runtime";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { message as notice } from "@/shared/ui/Message";
import type { ChatMessage } from "@/shared/uchat/core";
import type { ActivityAnchor } from "@/shared/uchat/ui/durableActivityPresentation";
import type { UChatMessageFocus } from "@/shared/uchat/ui/UChatThreadView";
import type { TrajectoryBinding, TrajectoryRow } from "@ui-chat-mira/core/trajectory";
import { activityTarget, chatLocation, messageBinding, sameBinding, type TrajectoryTarget } from "./identity";

export const TRAJECTORY_ID = "trajectory";
export const TRAJECTORY_INSTANCE_ID = "trajectory:thread";
type ChatIntent = UChatMessageFocus & TrajectoryBinding;
type Navigation = {
  available:boolean;
  target?: TrajectoryTarget;
  focus?: ChatIntent;
  open: (message:ChatMessage, activity:ActivityAnchor)=>void;
  locate: (binding:TrajectoryBinding,row:TrajectoryRow)=>void;
  locationKind: (binding:TrajectoryBinding,row:TrajectoryRow)=>"activity"|"message"|undefined;
  browse: ()=>void;
};
const Context = createContext<Navigation | null>(null);
export const useTrajectoryNavigation = () => useContext(Context);

/** Transient intent belongs to the visible ChatWorkspace, not the runtime,
 * recovery store or another account. Workbench keeps owning tab identity. */
export function TrajectoryNavigationProvider({children}:{children:ReactNode}) {
  const {t} = useTranslation();
  const workbench=useWorkbenchRuntime(), chat=useChatRuntime();
  const threadId=useChatRuntimeSelector(state=>state.activeThreadId);
  const available=useWorkbenchSelector(state=>state.registeredDefinitionIds.includes(TRAJECTORY_ID));
  const shown=useWorkbenchSelector(state=>!!threadId&&state.activeSessionId===chatWorkbenchThreadSessionId(threadId)&&state.auxiliaryVisible && state.auxiliaryGroup.activeSurfaceId===TRAJECTORY_INSTANCE_ID);
  const [target,setTarget]=useState<TrajectoryTarget>();
  const [focus,setFocus]=useState<ChatIntent>();
  const sequence=useRef(0);
  useEffect(()=>{
    setTarget(previous=>previous?.threadId===threadId && shown?previous:undefined);
    setFocus(previous=>previous?.threadId===threadId?previous:undefined);
  },[threadId,shown]);
  const currentMessage=(binding:TrajectoryBinding)=>{
    const state=chat.store.getState();
    if(state.activeThreadId!==binding.threadId || workbench.getActiveSessionId()!==chatWorkbenchThreadSessionId(binding.threadId))return;
    const actual=state.threads.find(thread=>thread.id===binding.threadId)?.messages.find(item=>item.id===binding.assistantMessageId);
    const owner=actual&&messageBinding(actual);
    if(actual&&owner&&sameBinding(owner,binding))return actual;
  };
  const locationFor=(binding:TrajectoryBinding,row:TrajectoryRow)=>{
    const current=currentMessage(binding);
    return current&&chatLocation(current,binding,row);
  };
  const unavailable=()=>notice.warning(t("app.workbench.trajectory.targetUnavailable"));
  return <Context.Provider value={{
    available,
    target: target?.threadId===threadId && shown?target:undefined,
    focus:focus?.threadId===threadId?focus:undefined,
    browse:()=>setTarget(undefined),
    open(source,activity){
      const binding=messageBinding(source), current=binding&&currentMessage(binding);
      const next=current&&activityTarget(current,activity);
      if(!next||!workbench.getSurfaceDefinition(TRAJECTORY_ID)){unavailable();return;}
      workbench.openSurface(TRAJECTORY_ID,{instanceId:TRAJECTORY_INSTANCE_ID});
      setTarget({...next,requestId:++sequence.current});
    },
    locationKind(binding,row){
      const location=locationFor(binding,row);
      return location?(location.activityId||location.textId?"activity":"message"):undefined;
    },
    locate(binding,row){
      const location=locationFor(binding,row);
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
