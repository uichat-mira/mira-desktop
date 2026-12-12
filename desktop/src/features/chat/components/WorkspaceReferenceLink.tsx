import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { parseWorkspaceReference, type WorkspaceFileView } from "@ui-chat-mira/core";
import { readWorkspaceFiles } from "@/shared/api/workspaceFiles";
import { isDesktopWorkspaceFilesAvailable } from "@/shared/platform/desktopWorkspaceFiles";
import type { ChatMessage } from "@/shared/uchat/core";
import { message as notice } from "@/shared/ui/Message";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { openWorkspaceFileSurface } from "@/features/workspace-files/WorkspaceFilesSurface";
import { WorkspaceFileActions, runWorkspaceFileAction } from "@/features/workspace-files/WorkspaceFileActions";

export const resolveMessageWorkspaceReference = (message: Pick<ChatMessage,"id"|"threadId">, href: string) =>
  readWorkspaceFiles({threadId:message.threadId,reference:{messageId:message.id,href}});

export function WorkspaceReferenceLink({message,href,children}: {
  message: Pick<ChatMessage,"id"|"threadId">; href: string; children?: ReactNode;
}) {
  const {t} = useTranslation();
  const runtime=useWorkbenchRuntime();
  const [busy,setBusy] = useState(false);
  const [menu,setMenu]=useState<WorkspaceFileView|null>(null);
  const [menuOpen,setMenuOpen]=useState(false);
  const mounted=useRef(true);
  const currentIdentity=useRef("");
  const identity=JSON.stringify([message.threadId,message.id,href]);
  currentIdentity.current=identity;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const path = parseWorkspaceReference(href);
  if (path === null || !isDesktopWorkspaceFilesAvailable())
    return <span title={t("chat.thread.workspaceReferenceUnavailable")}>{children}</span>;
  const resolve=async(action:"open"|"saveAs"|"menu")=>{
    if(busy)return;
    setBusy(true);
    try {
      const resource=await resolveMessageWorkspaceReference(message,href);
      if(!mounted.current||currentIdentity.current!==identity||runtime.getActiveSessionId()!=="chat:thread:"+message.threadId)return;
      if(action==="menu"){setMenu(resource);setMenuOpen(true);}
      else if(action==="saveAs"&&resource.node.kind==="file")await runWorkspaceFileAction(resource.target,"saveAs");
      else openWorkspaceFileSurface(runtime,resource.target);
    } catch(error){
      notice.error(error instanceof Error?error.message:t("chat.thread.workspaceReferenceUnavailable"));
    } finally {setBusy(false);}
  };
  return <span className="inline-flex max-w-full items-center gap-0.5 align-baseline" onContextMenu={event=>{event.preventDefault();void resolve("menu");}}>
    <button type="button" data-workspace-reference={href} disabled={busy} className="appearance-none text-left font-medium text-primary underline break-all"
      title={path} onClick={event=>void resolve(event.ctrlKey||event.metaKey?"saveAs":"open")}>
      {children}
    </button>
    <WorkspaceFileActions target={menu?.target} kind={menu?.node.kind} open={menuOpen}
      onOpenChange={open=>{if(open)void resolve("menu");else setMenuOpen(false);}}
      onOpenSurface={menu?()=>{openWorkspaceFileSurface(runtime,menu.target);}:undefined}/>
  </span>;
}
