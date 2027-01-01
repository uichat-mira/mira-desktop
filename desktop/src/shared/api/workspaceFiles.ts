import type { WorkspaceFileSource, WorkspaceFileTarget, WorkspaceFileView } from "@ui-chat-mira/core";
import {get, post} from "@/shared/lib/request";

export function readWorkspaceFiles(source:WorkspaceFileSource, options:{
  scopeKey?:string;relativePath?:string;view?:"metadata"|"children"|"preview";
}={}){
  return get<WorkspaceFileView>("/threads/"+encodeURIComponent(source.threadId)+"/workspace-files",{
    params:{...source.reference,...options},
  });
}

export type SkillDraftReview = {
  id: string;
  revision: string;
  updating: boolean;
  changes: {file: string; text: string; diff?: string; before?: string}[];
};

export function reviewSkillDraft({source,scopeKey,relativePath}: WorkspaceFileTarget, confirm?: string) {
  return post<SkillDraftReview | {saved: true; id: string}>(
    "/threads/" + encodeURIComponent(source.threadId) + "/workspace-files/skill-draft",
    confirm ? {confirm} : {}, {params: {...source.reference, scopeKey, relativePath}},
  );
}
