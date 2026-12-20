import { SkillDraftButton } from "./SkillDraftButton";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, File, FileCode, FileImage, FileText, Folder, FolderOpen, RefreshCw, ExternalLink, PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import i18n from "@/shared/i18n";
import { Button } from "@/shared/ui/Button";
import { useWorkbenchRuntime, useWorkbenchSelector } from "@/app/workbench/react";
import type { WorkbenchRuntime } from "@/app/workbench/runtime";
import type { WorkbenchSurfaceContext } from "@/app/workbench/types";
import { chatWorkbenchThreadSessionId } from "@/features/chat/core/workbenchScope";
import { parseWorkspaceReference, workspaceRelativePath, type WorkspaceFileNode, type WorkspaceFileSource, type WorkspaceFileTarget, type WorkspaceFileView } from "@ui-chat-mira/core";
import { readWorkspaceFiles } from "@/shared/api/workspaceFiles";
import { isDesktopWorkspaceFilesAvailable } from "@/shared/platform/desktopWorkspaceFiles";
import { WorkspaceFileActions, fileActionClass, runWorkspaceFileAction } from "./WorkspaceFileActions";
import { WorkspaceDocumentPreview } from "./WorkspaceDocumentPreview";
import { WorkspaceTextPreview } from "./WorkspaceTextPreview";

export const WORKSPACE_FILES_DEFINITION_ID = "workspace-files";
const key="app.workbench.files";
const addressPrefix="mira-workspace-files:";
const basename=(value:string)=>value==="."?i18n.t(key+".root"):value.split("/").at(-1)??value;
export const workspaceFileAddress=(target:WorkspaceFileTarget)=>addressPrefix+JSON.stringify(target);
export function parseWorkspaceFileAddress(address:unknown):WorkspaceFileTarget|null {
  if(typeof address!=="string"||!address.startsWith(addressPrefix)||address.length>20000)return null;
  try{
    const value=JSON.parse(address.slice(addressPrefix.length)) as WorkspaceFileTarget;
    const source=value?.source;
    if(typeof source?.threadId!=="string"||!source.threadId||source.threadId.length>128||
       typeof value.scopeKey!=="string"||!/^[a-f0-9]{64}$/.test(value.scopeKey)||
       workspaceRelativePath(value.relativePath)!==value.relativePath)return null;
    const reference=source.reference;
    if(reference!==undefined&&(typeof reference?.messageId!=="string"||!reference.messageId||reference.messageId.length>128||parseWorkspaceReference(reference.href)===null))return null;
    return {source:{threadId:source.threadId,...(reference?{reference:{messageId:reference.messageId,href:reference.href}}:{})},scopeKey:value.scopeKey,relativePath:value.relativePath};
  }catch{return null;}
}
export function openWorkspaceFileSurface(runtime:WorkbenchRuntime,target:WorkspaceFileTarget){
  if(runtime.getActiveSessionId()!==chatWorkbenchThreadSessionId(target.source.threadId))return false;
  runtime.openSurface(WORKSPACE_FILES_DEFINITION_ID,{resourceAddress:workspaceFileAddress(target),title:basename(target.relativePath)});
  return true;
}

export function registerWorkspaceFiles(runtime:WorkbenchRuntime,native=isDesktopWorkspaceFilesAvailable()){
  const icon=<FolderOpen className="h-4 w-4" aria-hidden="true"/>;
  return runtime.registerSurface({
    id:WORKSPACE_FILES_DEFINITION_ID,kind:"workspace-files",title:()=>i18n.t(key+".title"),icon,
    ...(native?{entry:{title:i18n.t(key+".title"),description:i18n.t(key+".entry"),icon}}:{}),
    keepAlive:true,
    recovery:{
      manual:true,
      capture:instance=>instance.resourceAddress?{version:1,address:instance.resourceAddress}:{version:1,address:null},
      restore:checkpoint=>{
        if(!checkpoint||typeof checkpoint!=="object"||!("version" in checkpoint)||checkpoint.version!==1||!("address" in checkpoint))return null;
        if(checkpoint.address===null)return {};
        const target=parseWorkspaceFileAddress(checkpoint.address);
        return target?{resourceAddress:workspaceFileAddress(target)}:null;
      },
    },
    create:context=><WorkspaceFilesSurface key={context.owner.occurrenceId} context={context} runtime={runtime} native={native}/>,
  });
}
export function WorkspaceFilesRegistration(){
  const runtime=useWorkbenchRuntime();
  useEffect(()=>registerWorkspaceFiles(runtime),[runtime]);
  return null;
}
function Empty({children}:{children:React.ReactNode}){
  return <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-5 text-center text-sm text-text-secondary">{children}</div>;
}
function WorkspaceFilesSurface({context,runtime,native}:{context:WorkbenchSurfaceContext;runtime:WorkbenchRuntime;native:boolean}){
  const {t}=useTranslation();
  const visible=useWorkbenchSelector(s=>s.auxiliaryVisible);
  const threadId=context.owner.sessionId.startsWith("chat:thread:")?context.owner.sessionId.slice("chat:thread:".length):null;
  const initial=context.instance.resourceAddress?parseWorkspaceFileAddress(context.instance.resourceAddress):null;
  if(!native)return <Empty>{t(key+".unavailable")}</Empty>;
  if(!threadId)return <Empty>{t(key+".noThread")}</Empty>;
  if(context.instance.resourceAddress&&(!initial||initial.source.threadId!==threadId))return <Empty>{t(key+".unavailable")}</Empty>;
  if(context.instance.dormant)return <Empty>
    <div className="break-all">{initial?.relativePath??t(key+".title")}</div>
    <Button size="sm" onClick={()=>runtime.resumeSurface(context.owner)}>{t(key+".restore")}</Button>
  </Empty>;
  return <WorkspaceFilesBody context={context} runtime={runtime} initial={initial} threadId={threadId} visible={visible&&context.active}/>;
}

function ancestors(value:string){
  const parts=value==="."?[]:value.split("/");
  return new Set([".",...parts.slice(0,-1).map((_,i)=>parts.slice(0,i+1).join("/"))]);
}

function WorkspaceFilesBody({context,runtime,initial,threadId,visible}:{
  context:WorkbenchSurfaceContext;runtime:WorkbenchRuntime;initial:WorkspaceFileTarget|null;threadId:string;visible:boolean;
}){
  const {t}=useTranslation();
  const [source]=useState<WorkspaceFileSource>(()=>initial?.source??{threadId});
  const [request,setRequest]=useState<{scopeKey?:string;relativePath?:string}>(()=>initial?{scopeKey:initial.scopeKey,relativePath:initial.relativePath}:{});
  const [view,setView]=useState<WorkspaceFileView|null>(null);
  const [scope,setScope]=useState<string|undefined>(initial?.scopeKey);
  const [expanded,setExpanded]=useState(()=>ancestors(initial?.relativePath??"."));
  const [revision,setRevision]=useState(0);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [imageFailed,setImageFailed]=useState(false);
  const [treeVisible,setTreeVisible]=useState(true);
  const initialExpansion=useRef(true);
  const ownerRef=useRef(context.owner);
  ownerRef.current=context.owner;
  useEffect(()=>{
    if(!visible)return;
    let stale=false;
    setLoading(true);setError("");setView(null);setImageFailed(false);
    void readWorkspaceFiles(source,{...request,view:"preview"}).then(result=>{
      if(stale)return;
      setView(result);setScope(result.target.scopeKey);
      if(initialExpansion.current){
        initialExpansion.current=false;
        setExpanded(previous=>new Set([...previous,...ancestors(result.node.relativePath),...(result.node.kind==="directory"?[result.node.relativePath]:[])]));
      }
      runtime.updateSurfaceMetadata(ownerRef.current,{resourceAddress:workspaceFileAddress(result.target),title:basename(result.node.relativePath)});
    }).catch(error=>{
      if(!stale)setError(error instanceof Error?error.message:String(error));
    }).finally(()=>{if(!stale)setLoading(false);});
    return()=>{stale=true;};
  },[source,request,revision,runtime,visible]);
  const select=(node:WorkspaceFileNode)=>{
    if(!scope)return;
    setRequest({scopeKey:scope,relativePath:node.relativePath});
  };
  const toggle=(relativePath:string)=>{
    setExpanded(previous=>{
      const next=new Set(previous);
      if(next.has(relativePath))next.delete(relativePath);else next.add(relativePath);
      return next;
    });
  };
  const selected=request.relativePath??view?.node.relativePath??".";
  const refresh=()=>{
    if(view)setRequest({scopeKey:view.target.scopeKey,relativePath:view.node.relativePath});
    setRevision(value=>value+1);
  };
  const reopenCurrent=()=>{
    initialExpansion.current=true;
    setScope(undefined);setView(null);setRequest({});setExpanded(new Set(["."]));setRevision(value=>value+1);
  };
  return <div className="flex h-full min-h-0 flex-col bg-surface-primary">
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border px-3">
      <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary" title={selected}>{basename(selected)}</span>
      {view && !loading && /^skill-drafts\/[a-z0-9-]+\/SKILL\.md$/.test(view.node.relativePath) &&
        <SkillDraftButton key={workspaceFileAddress(view.target)} target={view.target}/>}
      <Button size="xs" variant="outline" disabled={!view||loading} aria-label={t(key+".open")} title={t(key+".open")} onClick={()=>view&&void runWorkspaceFileAction(view.target,"open")}>
        <ExternalLink className="h-3.5 w-3.5"/>{t(key+".openShort")}
      </Button>
      <WorkspaceFileActions target={loading?undefined:view?.target} kind={view?.node.kind}/>
      <span className="mx-1 h-4 w-px shrink-0 bg-border"/>
      <button type="button" className={fileActionClass+(treeVisible?" bg-surface-secondary text-icon-primary":"")} aria-label={t(key+".toggleTree")} title={t(key+".toggleTree")} aria-pressed={treeVisible} onClick={()=>setTreeVisible(value=>!value)}>
        <PanelRight className="h-4 w-4"/>
      </button>
    </div>
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div data-workspace-file-preview className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {loading?<Empty>{t(key+".loading")}</Empty>:error?<Empty>
          <div role="alert" className="break-all text-danger-text">{error}</div>
          {!source.reference&&<Button size="sm" onClick={reopenCurrent}>{t(key+".reopen")}</Button>}
          <Button size="sm" variant="outline" onClick={refresh}>{t(key+".refresh")}</Button>
        </Empty>:view?.node.kind==="file"?
          view.preview?.kind==="image"&&!imageFailed?
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
              <img className="block max-h-full max-w-full object-contain" src={view.preview.dataUrl} alt={basename(view.node.relativePath)} draggable={false} onError={()=>setImageFailed(true)}/>
            </div>:
          view.preview?.kind==="document"?
            visible && <WorkspaceDocumentPreview preview={view.preview}/>:
          view.preview?.kind==="text"?
            <WorkspaceTextPreview path={view.node.relativePath} text={view.preview.text}/>:
            <Empty>{t(key+(imageFailed?".previewFailed":".unsupported"))}</Empty>:null}
      </div>
      {treeVisible&&scope?<div data-workspace-file-tree className="flex min-h-0 w-[clamp(120px,32%,240px)] shrink-0 flex-col border-l border-border">
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-2">
          <span className="min-w-0 flex-1 truncate text-xs text-text-secondary" title={t(source.reference?key+".originalWorkspace":key+".currentWorkspace")}>{t(source.reference?key+".originalWorkspace":key+".currentWorkspace")}</span>
          <button className={fileActionClass} type="button" aria-label={t(key+".refresh")} title={t(key+".refresh")} onClick={refresh}><RefreshCw className="h-3.5 w-3.5"/></button>
          <WorkspaceFileActions target={{source,scopeKey:scope,relativePath:"."}} kind="directory"/>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <FileTreeRow node={{relativePath:".",kind:"directory"}} depth={0} source={source} scopeKey={scope} expanded={expanded} selected={selected} revision={revision} visible={visible} onSelect={select} onToggle={toggle}/>
        </div>
      </div>:null}
    </div>
  </div>;
}

type TreeProps={node:WorkspaceFileNode;depth:number;source:WorkspaceFileSource;scopeKey:string;expanded:Set<string>;selected:string;revision:number;visible:boolean;onSelect:(node:WorkspaceFileNode)=>void;onToggle:(relativePath:string)=>void};
function FileTreeRow(props:TreeProps){
  const {node,depth,source,scopeKey,expanded,selected,revision,visible,onSelect,onToggle}=props;
  const {t}=useTranslation();
  const [menuOpen,setMenuOpen]=useState(false);
  const [children,setChildren]=useState<WorkspaceFileNode[]|null>(null);
  const [truncated,setTruncated]=useState(false);
  const [error,setError]=useState("");
  const isDirectory=node.kind==="directory";
  const isRoot=node.relativePath===".";
  const extension=node.relativePath.split(".").at(-1)?.toLowerCase();
  const FileIcon=["svg","png","jpg","jpeg","gif","webp","bmp","ico"].includes(extension??"")?FileImage:["html","css","js","ts","tsx","jsx","json","xml","py","sh"].includes(extension??"")?FileCode:["txt","md","log","csv"].includes(extension??"")?FileText:File;
  const isExpanded=isDirectory&&(isRoot||expanded.has(node.relativePath));
  const target={source,scopeKey,relativePath:node.relativePath};
  const rowRef=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(selected===node.relativePath&&visible)rowRef.current?.scrollIntoView?.({block:"nearest"});
  },[selected,node.relativePath,visible]);
  useEffect(()=>{
    if(!isExpanded||!visible)return;
    let stale=false;
    setChildren(null);setError("");setTruncated(false);
    void readWorkspaceFiles(source,{scopeKey,relativePath:node.relativePath,view:"children"}).then(result=>{
      if(!stale){setChildren(result.entries??[]);setTruncated(result.truncated===true);}
    }).catch(error=>{if(!stale)setError(error instanceof Error?error.message:String(error));});
    return()=>{stale=true;};
  },[source,scopeKey,node.relativePath,isExpanded,visible,revision]);
  return <div>
    {!isRoot&&<div className={"group flex min-w-0 items-center rounded-ui-control "+(selected===node.relativePath?"bg-surface-tertiary":"hover:bg-surface-secondary")}
      onContextMenu={event=>{event.preventDefault();setMenuOpen(true);}}>
      <button ref={rowRef} type="button" className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
        style={{paddingLeft:Math.min(Math.max(0,depth-1),12)*12+4}} title={node.relativePath} aria-expanded={isDirectory?isExpanded:undefined}
        onClick={event=>{
          if((event.ctrlKey||event.metaKey)&&!isDirectory){void runWorkspaceFileAction(target,"saveAs");return;}
          if(isDirectory)onToggle(node.relativePath);
          onSelect(node);
        }}>
        {isDirectory?(isExpanded?<ChevronDown className="h-3.5 w-3.5 shrink-0"/>:<ChevronRight className="h-3.5 w-3.5 shrink-0"/>):<span className="w-3.5 shrink-0"/>}
        {isDirectory?<Folder className="h-4 w-4 shrink-0 text-icon-secondary"/>:<FileIcon className="h-4 w-4 shrink-0 text-icon-secondary"/>}
        <span className="truncate">{basename(node.relativePath)}</span>
      </button>
      <div className="shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 data-[open=true]:opacity-100" data-open={menuOpen}><WorkspaceFileActions target={target} kind={node.kind} open={menuOpen} onOpenChange={setMenuOpen}/></div>
    </div>}
    {isExpanded?(error?<p role="alert" className="px-3 py-1 text-xs text-danger-text">{error}</p>:children===null?<p className="px-3 py-1 text-xs text-text-tertiary">{t(key+".loading")}</p>:<>
      {children.map(child=><FileTreeRow key={child.relativePath} {...props} node={child} depth={depth+1}/>)}
      {children.length===0&&<p className="px-3 py-1 text-xs text-text-tertiary">{t(key+".empty")}</p>}
      {truncated&&<p className="px-3 py-1 text-xs text-text-tertiary">{t(key+".truncated")}</p>}
    </>):null}
  </div>;
}
