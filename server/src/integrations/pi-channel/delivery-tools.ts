import { parseWorkspaceReference } from "@ui-chat-mira/core";
import type { AgentRun } from "@/agent/types";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import type { ToolImplementation, ToolInvocationContext } from "@/tools/core/definitions";
import { registerTool } from "@/harness/registry";
import { channelAccessCurrent, isSharedAudience, type Binding } from "./bindings";
import { availableTargets, deliveryReceipt, sendToTarget, targetId } from "./delivery";
import { DeliveryError, inspectFile, type FileRef } from "./delivery-file";

function label(b:Binding) {
  const peer = b.channel === "weixin" ? "微信本人" : b.channel === "feishu" ?
    "飞书"+(b.kind === "group" ? "群 " : "私聊 ")+b.chatId+(b.topicId ? " 话题 "+b.topicId.slice(-6) : "") :
    (b.channel === "qq" ? "QQ" : "企微")+(b.kind === "group" ? "群 " : "私聊 ")+b.chatId;
  return peer+" · "+targetId(b).slice(-6);
}

export function describeSend(run:AgentRun,args:Record<string,unknown>) {
  const target = availableTargets(run.userId,run.runtimeInput?.channelAccess).find(b => targetId(b) === args.targetId);
  if (!target) return;
  const file = args.file as FileRef | undefined;
  const name = file && parseWorkspaceReference(file.href);
  if (name && !args.text) return "发送文件 "+name+" 至 "+label(target);
  if (!file && typeof args.text === "string" && args.text.trim())
    return "发送至 "+label(target)+" · "+args.text;
}

function nativeRun(ctx: ToolInvocationContext) {
  const run = ctx.turnId && agentRunRepository.get(ctx.turnId);
  if (!run || run.status !== "running" || run.userId !== ctx.userId || run.threadId !== ctx.threadId ||
      !run.runtimeInput?.durableCandidate || ctx.signal.aborted) throw new DeliveryError("invalid_run");
  const access = run.runtimeInput.channelAccess;
  if (access && !channelAccessCurrent(run.userId,run.threadId,access)) throw new DeliveryError("revoked");
  return run;
}

function result(value:unknown,isError=false) {
  return {content:[{type:"text" as const,text:JSON.stringify(value)}],isError};
}

const string = {type:"string",minLength:1};
const schema = (properties:Record<string,unknown>,required:string[]=[]) =>
  ({type:"object",properties,required,additionalProperties:false});
const tools:ToolImplementation[] = [
  {
    definition:{
      id:"channel_targets", title:"WeChat / WeCom / Feishu / QQ recipients and delivery status", domain:"pi_channel",
      source:"internal",mode:"sync",tags:["微信","企微","企业微信","飞书","QQ","收件人","文件","发送","channel","delivery"],
      description:"List reachable WeChat, WeCom, Feishu and QQ targets for an explicit user request. current marks the originating chat. Ask the user if the recipient is ambiguous. To prepare a file pass fileHref, the exact #mira-workspace/ link already published in this conversation. For a delivery receipt pass deliveryId instead. Never guess a target ID.",
      inputSchema:schema({fileHref:string,deliveryId:string}),
      behavior:{readOnly:true,openWorld:false},
      capabilities:{sideEffect:"none",requiresApproval:false},
    },
    async execute(ctx) {
      const run = nativeRun(ctx);
      const {fileHref,deliveryId} = ctx.args;
      try {
        if (typeof deliveryId === "string") return result(deliveryReceipt(run,deliveryId));
        const access = run.runtimeInput?.channelAccess;
        const targets = availableTargets(run.userId,access).map(b => ({
          targetId:targetId(b),channel:b.channel,kind:b.kind,current:access?.id===b.id,
          ...(isSharedAudience(access) ? {label:"当前会话"} : {label:label(b),instance:b.instanceId,chat:b.chatId}),
        }));
        if (!targets.length) throw new DeliveryError("target_unavailable");
        const file = typeof fileHref === "string" ? (await inspectFile(run,fileHref)).file : undefined;
        return result({targets,file});
      } catch (error) {
        return result({error:error instanceof DeliveryError ? error.message : "unavailable"},true);
      }
    },
  },
  {
    definition:{
      id:"channel_send",title:"Send WeChat / WeCom / Feishu / QQ text or file on explicit request",domain:"pi_channel",
      source:"internal",mode:"sync",tags:["微信","企业微信","企微","飞书","QQ","发送","交付","文件","channel","send","delivery"],
      description:"Only when the user explicitly asks to send text or a file. Use one exact targetId from channel_targets and either text or its complete file object. For a new file first publish its Markdown workspace link, then use channel_targets(fileHref). Never send the ordinary chat reply with this tool. Accepted means platform acknowledgement, not read. For pending or unknown check deliveryId, never resend. QQ active sends to another target are not enabled by Mira yet.",
      inputSchema:schema({targetId:string,text:{...string,maxLength:64000},
        file:schema({messageId:string,href:string,sha256:{type:"string",pattern:"^[a-f0-9]{64}$"}},
          ["messageId","href","sha256"])},["targetId"]),
      behavior:{readOnly:false,destructive:false,idempotent:false,openWorld:true},
      capabilities:{sideEffect:"network",networkAccess:true,requiresApproval:true,longRunning:true},
    },
    async execute(ctx) {
      const run = nativeRun(ctx);
      const {targetId:id,text,file} = ctx.args;
      if (typeof id !== "string" || (file === undefined) === (text === undefined) ||
          (typeof text === "string" && !text.trim())) return result({error:"expected_one_text_or_file"},true);
      try {
        const sent = await sendToTarget(run,id,typeof text === "string" ? {kind:"text",text} :
          {kind:"file",file:file as FileRef},ctx.signal);
        return result(sent,sent.status === "failed" || sent.status === "unknown");
      } catch (error) {
        return result({error:error instanceof DeliveryError ? error.message : "verify_before_retry"},true);
      }
    },
  },
];

export function installDeliveryTools() {
  for (const tool of tools) registerTool(tool);
}
