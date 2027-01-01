import { reviewDraft } from "../skills/draft.js";
import { isAppError } from "@/utils/errors.js";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { readWorkspaceFileView, resolveWorkspaceNativeTarget } from "@/services/workspace-files.service.js";
import { success } from "@/utils/index.js";
import { badRequest, forbidden, routeHandler } from "@/utils/route-errors.js";

type Query={messageId?:string;href?:string;scopeKey?:string;relativePath?:string;view?:"metadata"|"children"|"preview"};
type Route={Params:{id:string};Querystring:Query};
const schema={
  tags:["Threads"],security:[{bearerAuth:[]}],
  params:{type:"object",required:["id"],properties:{id:{type:"string",minLength:1,maxLength:128}}},
  querystring:{type:"object",additionalProperties:false,properties:{
    messageId:{type:"string",minLength:1,maxLength:128},href:{type:"string",minLength:1,maxLength:8192},
    scopeKey:{type:"string",pattern:"^[a-f0-9]{64}$"},relativePath:{type:"string",minLength:1,maxLength:8192},
    view:{enum:["metadata","children","preview"]},
  }},
};
function input(request:FastifyRequest<Route>){
  const token=request.headers.authorization;
  if(request.remoteDevice||request.cloudRemoteCaller||!token?.startsWith("Bearer ")||!verifyLocalBrowserProfileToken(token.slice(7)))
    throw forbidden("Workspace files require a current local desktop login");
  const {messageId,href,scopeKey,relativePath}=request.query;
  if(Boolean(messageId)!==Boolean(href))throw badRequest("Incomplete workspace reference");
  return {userId:request.authUser!.id,source:{threadId:request.params.id,...(messageId&&href?{reference:{messageId,href}}:{})},scopeKey,relativePath};
}
export async function registerWorkspaceFilesRoutes(app:FastifyInstance){
  type DraftRoute = Route & {Body:{confirm?:string}};
  app.post<DraftRoute>("/threads/:id/workspace-files/skill-draft",{
    schema:{...schema,body:{type:"object",additionalProperties:false,properties:{confirm:{type:"string",pattern:"^[a-f0-9]{64}$"}}}},
  },routeHandler<DraftRoute>("Failed to review Skill draft",async request=>{
    const source = input(request);
    try {
      return success(await reviewDraft(source,request.body.confirm),"Skill draft");
    } catch (error) {
      if (isAppError(error)) throw error;
      throw badRequest(error instanceof Error ? error.message : "技能草稿无法加载");
    }
  }));
  app.get<Route>("/threads/:id/workspace-files",{schema},routeHandler("Failed to read workspace files",async request=>
    success(await readWorkspaceFileView(input(request),request.query.view??"metadata"))));
  app.get<Route>("/threads/:id/workspace-files/native-target",{schema},routeHandler("Failed to resolve native workspace target",async request=>
    success(await resolveWorkspaceNativeTarget(input(request)))));
}
