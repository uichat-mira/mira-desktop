import type {WorkspaceFileTarget, WorkspaceNativeAction} from "@ui-chat-mira/core";
import {getDesktopRuntime} from "./desktopRuntime";
import {getSession} from "../lib/sessionStorage";

export interface DesktopWorkspaceFilesBridge {
  perform(target:WorkspaceFileTarget, action:WorkspaceNativeAction, localAccessToken:string):Promise<"done"|"cancelled">;
}
export function isDesktopWorkspaceFilesAvailable(){
  return getDesktopRuntime().hostKind==="electron" && typeof globalThis.window?.desktopWorkspaceFiles?.perform==="function";
}
export function performWorkspaceFileAction(target:WorkspaceFileTarget,action:WorkspaceNativeAction){
  const bridge=globalThis.window?.desktopWorkspaceFiles;
  const token=getSession()?.token;
  if(!isDesktopWorkspaceFilesAvailable()||!bridge||!token)throw new Error("Local workspace file actions are unavailable");
  return bridge.perform(target,action,token);
}
