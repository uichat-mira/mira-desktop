import type { FastifyInstance, FastifyRequest } from "fastify";
import { success } from "@/utils";
import { successEnvelope } from "@/routes/schema-helpers";
import { forbidden, routeHandler } from "@/utils/route-errors";
import { prepareEventStreamReply } from "@/routes/proxy-provider/stream-protocol";
import { listTrajectoryRuns, trajectoryPage, readTrajectoryDetail, observeTrajectory } from "./trajectory-service";

const ident={type:"string",minLength:1,maxLength:128} as const;
const num={type:"integer",minimum:1,maximum:Number.MAX_SAFE_INTEGER} as const;
const params={type:"object",required:["threadId","runId"],additionalProperties:false,properties:{threadId:ident,runId:ident}} as const;
const pageQuery={type:"object",additionalProperties:false,properties:{conversationId:num,limit:{type:"integer",minimum:1,maximum:40},after:{...num,minimum:0}}} as const;
const string={type:"string"} as const, number={type:"number"} as const, bool={type:"boolean"} as const;
const nullableNumber={type:"number",nullable:true} as const;
const binding={threadId:ident,runId:ident,assistantMessageId:ident};
const row={type:"object",additionalProperties:false,required:["id","order","conversationId","kind","status"],properties:{
  id:ident,order:num,conversationId:num,parentConversationId:num,parentTaskId:num,kind:{enum:["model","generation","tool","receipt","child"]},
  taskId:num,entryId:num,assistantEntryId:num,callId:string,toolId:string,nativeTool:string,status:string,provider:string,model:string,
  reportedTokens:nullableNumber,startedAt:number,endedAt:number,taskWallMs:number,textPreview:string,textTruncated:bool,
  chatTextIds:{type:"array",items:string},resultEntryId:num,diagnosticCodes:{type:"array",items:string}
}} as const;
const content={type:"object",additionalProperties:false,required:["state"],properties:{
  state:{enum:["available","non_text","not_recorded"]},preview:string,truncated:bool,omittedNonTextBlocks:num
}} as const;
const runPage={type:"object",additionalProperties:false,required:["threadId","runs"],properties:{
  threadId:ident,next:string,runs:{type:"array",items:{type:"object",additionalProperties:false,required:[...Object.keys(binding),"status","createdAt","updatedAt"],
    properties:{...binding,status:string,createdAt:string,updatedAt:string}}}
}} as const;
const tracePage={type:"object",additionalProperties:false,required:[...Object.keys(binding),"source","conversationId","rows","reportedUsageTokens","usageCoverage"],properties:{
  ...binding,source:{enum:["live","history"]},conversationId:num,rows:{type:"array",items:row},nextAfter:num,reportedUsageTokens:nullableNumber,usageCoverage:{const:"reported_only"}
}} as const;
const detail={type:"object",additionalProperties:false,required:[...Object.keys(binding),"row","arguments","result"],properties:{
  ...binding,row,arguments:content,result:content
}} as const;

type Params={threadId:string;runId:string};
const local=(request:FastifyRequest)=>{
  if(!request.authUser||request.remoteDevice||request.cloudRemoteCaller)throw forbidden("Local trajectory only");
  return request.authUser.id;
};
export function registerTrajectoryRoutes(app:FastifyInstance){
  app.get<{Params:{threadId:string};Querystring:{limit?:number;next?:string}}>("/threads/:threadId/trajectory/runs",
    {schema:{params:{type:"object",required:["threadId"],additionalProperties:false,properties:{threadId:ident}},
      querystring:{type:"object",additionalProperties:false,properties:{limit:{type:"integer",minimum:1,maximum:40},next:{type:"string",maxLength:512}}},
      response:{200:successEnvelope(runPage)}}},
    routeHandler("读取轨迹失败",async(request,reply)=>{
      reply.header("Cache-Control","no-store");
      return success(listTrajectoryRuns(local(request),request.params.threadId,request.query.limit,request.query.next));
    }));
  app.get<{Params:Params;Querystring:{conversationId?:number;limit?:number;after?:number}}>("/threads/:threadId/trajectory/runs/:runId",
    {schema:{params,querystring:pageQuery,response:{200:successEnvelope(tracePage)}}},
    routeHandler("读取轨迹失败",async(request,reply)=>{
      reply.header("Cache-Control","no-store");
      return success(await trajectoryPage({userId:local(request),...request.params},request.query.conversationId,request.query.limit,request.query.after));
    }));
  app.get<{Params:Params & {rowId:string};Querystring:{conversationId:number}}>("/threads/:threadId/trajectory/runs/:runId/rows/:rowId",
    {schema:{params:{...params,required:[...params.required,"rowId"],properties:{...params.properties,rowId:ident}},
      querystring:{type:"object",required:["conversationId"],additionalProperties:false,properties:{conversationId:num}},response:{200:successEnvelope(detail)}}},
    routeHandler("读取轨迹详情失败",async(request,reply)=>{
      reply.header("Cache-Control","no-store");
      return success(await readTrajectoryDetail({userId:local(request),threadId:request.params.threadId,runId:request.params.runId},request.query.conversationId,request.params.rowId));
    }));
  app.get<{Params:Params}>("/threads/:threadId/trajectory/runs/:runId/events",
    {schema:{params}},
    routeHandler("观察轨迹失败",async(request,reply)=>{
      const stream=observeTrajectory({userId:local(request),...request.params});
      reply.raw.once("close",()=>stream.destroy());
      prepareEventStreamReply(reply);
      reply.raw.setHeader("Cache-Control","no-store, no-transform");
      return reply.send(stream);
    }));
}
