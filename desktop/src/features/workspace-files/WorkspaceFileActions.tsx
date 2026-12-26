import { Ellipsis, ExternalLink, FolderOpen, Download, Copy, PanelRightOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceFileTarget, WorkspaceNativeAction } from "@ui-chat-mira/core";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { message } from "@/shared/ui/Message";
import { performWorkspaceFileAction } from "@/shared/platform/desktopWorkspaceFiles";

const key = "app.workbench.files";
export const fileActionClass = "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ui-control text-icon-secondary hover:bg-surface-secondary hover:text-icon-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20";

export async function runWorkspaceFileAction(target: WorkspaceFileTarget, action: WorkspaceNativeAction) {
  try {
    await performWorkspaceFileAction(target, action);
  } catch (error) {
    message.error(error instanceof Error ? error.message : String(error));
  }
}

export function WorkspaceFileActions({target,kind,open,onOpenChange,onOpenSurface}: {
  target?: WorkspaceFileTarget;
  kind?: "file"|"directory";
  open?:boolean;
  onOpenChange?:(open:boolean)=>void;
  onOpenSurface?:()=>void;
}) {
  const {t}=useTranslation();
  return <DropdownMenu open={open} onOpenChange={onOpenChange} align="end" sideOffset={4}
    trigger={<button type="button" className={fileActionClass} aria-label={t(key+".actions")} title={t(key+".actions")}><Ellipsis className="h-4 w-4"/></button>}
    items={target ? [
      ...(onOpenSurface?[{id:"surface",label:t(key+".openSurface"),leadingIcon:<PanelRightOpen className="h-4 w-4"/>}]:[]),
      {id:"reveal",label:t(key+".reveal"),leadingIcon:<FolderOpen className="h-4 w-4"/>},
      {id:"open",label:t(key+".open"),leadingIcon:<ExternalLink className="h-4 w-4"/>},
      ...(kind==="file"?[{id:"saveAs",label:t(key+".saveAs"),leadingIcon:<Download className="h-4 w-4"/>}]:[]),
      {id:"copyPath",label:t(key+".copyPath"),leadingIcon:<Copy className="h-4 w-4"/>},
    ]:[]}
    onSelect={item=>{
      if(item.id==="surface"){onOpenSurface?.();return;}
      if(target)void runWorkspaceFileAction(target,item.id as WorkspaceNativeAction);
    }}/>;
}
