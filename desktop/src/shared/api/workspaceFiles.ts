import type { WorkspaceFileSource, WorkspaceFileView } from "@ui-chat-mira/core";
import {get} from "@/shared/lib/request";

export function readWorkspaceFiles(source:WorkspaceFileSource, options:{
  scopeKey?:string;relativePath?:string;view?:"metadata"|"children"|"preview";
}={}){
  return get<WorkspaceFileView>("/threads/"+encodeURIComponent(source.threadId)+"/workspace-files",{
    params:{...source.reference,...options},
  });
}
