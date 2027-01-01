import { createHash } from "node:crypto";
import type { Attachment, ChannelScope, DeliveryResult, OutboundMessage } from "@ui-chat-mira/pi-channel";
import type { AgentRun } from "@/agent/types";
import { getSqlite } from "@/db";
import { threadRepository } from "@/db/repositories/thread.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { ownedWorkspaceReference } from "@/services/workspace-reference.service";
import { threadService } from "@/services/thread.service";
import { channelAccessCurrent, currentConversationRoot, isSharedAudience, listBindings, liveBinding,
  resolveBinding, type Binding, type ChannelAccess } from "./bindings";
import { replyTargetForRun, submittedBy } from "./inbox";
import { DeliveryError, inspectFile, type FileRef } from "./delivery-file";

type Transport = {
  signal: AbortSignal;
  ready(): boolean;
  send(message: OutboundMessage): Promise<DeliveryResult>;
};
type Payload = {kind:"result"} | {kind:"text";text:string} | {kind:"file";file:FileRef};
type State = "pending" | "accepted" | "failed" | "unknown";
type Row = {
  id: string; user_id: number; thread_id: string; run_id: string; binding_id: string;
  kind: Payload["kind"]; state: State; code: string | null; next_part: number;
  payload: string | null; digest: string | null; receipts: string;
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const key = (user:number, binding: Pick<Binding,"channel"|"instanceId">) =>
  JSON.stringify([user,binding.channel,binding.instanceId]);
const ports = new Map<string,Transport>();
const targetIdFromBinding = (id:string) => "dst_"+hash(id).slice(0,24);
export const targetId = (b: Binding) => targetIdFromBinding(b.id);
export const channelTool = (name:string) => name === "channel_targets" || name === "channel_send";

export function connectDelivery(scope:ChannelScope, port:Transport) {
  const id = key(Number(scope.accountId),scope);
  ports.set(id,port);
  port.signal.addEventListener("abort",() => {
    if (ports.get(id) === port) ports.delete(id);
  },{once:true});
  restoreDeliveries(scope);
}

export function restoreDeliveries(scope:ChannelScope) {
  const user = Number(scope.accountId);
  const port = ports.get(key(user,scope));
  if (!port?.ready()) return;
  const rows = getSqlite().prepare(`SELECT d.id FROM pi_channel_deliveries d
    JOIN pi_channel_bindings b ON b.id=d.binding_id AND b.user_id=d.user_id
    WHERE d.user_id=? AND b.channel=? AND b.instance_id=? AND d.state='pending' ORDER BY d.rowid`)
    .all(user,scope.channel,scope.instanceId) as {id:string}[];
  void (async () => {
    for (const {id} of rows) {
      if (port.signal.aborted) break;
      await deliver(id);
    }
  })().catch(() => console.warn("Channel delivery recovery could not finish"));
}

function supported(binding: Binding) {
  if (binding.channel === "feishu") return true;
  return !binding.topicId && (binding.channel === "wecom" || binding.channel === "qq" || binding.kind === "direct");
}

export function availableTargets(user:number, access?: ChannelAccess) {
  if (!ports.size) return [];
  return listBindings(user).filter(b =>
    (!isSharedAudience(access) || access?.id === b.id) && supported(b) &&
    ports.get(key(user,b))?.ready() && resolveBinding(user,b)?.id === b.id);
}

function authorized(run:AgentRun,target:Binding) {
  const access = run.runtimeInput?.channelAccess;
  return !!run.runtimeInput?.durableCandidate && threadRepository.findById(run.threadId,run.userId)?.status === "active" && (!access ||
    (channelAccessCurrent(run.userId,run.threadId,access) &&
     (!isSharedAudience(access) || target.id === access.id))) &&
    currentConversationRoot(run.userId,run.threadId,access) === run.runtimeInput.workspaceRoot &&
    resolveBinding(run.userId,target)?.id === target.id;
}

function queue(user:number,thread:string,run:string,target:Binding,payload:Payload) {
  const content = payload.kind === "file" ? [payload.file.href,payload.file.sha256] :
    payload.kind === "text" ? payload.text : null;
  const id = hash([user,thread,run,target.id,payload.kind,content]);
  getSqlite().prepare(`INSERT INTO pi_channel_deliveries
    (id,user_id,thread_id,run_id,binding_id,kind,payload) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO NOTHING`).run(id,user,thread,run,target.id,payload.kind,
      payload.kind === "result" ? null : JSON.stringify(payload));
  return id;
}

// Inside the admission transaction. A desktop task, /status or /resume
// never creates an entitlement to push a result to an arbitrary IM peer.
export function queueReturn(user:number,target:Binding,runId:string) {
  queue(user,target.threadId,runId,target,{kind:"result"});
}

function read(id:string) {
  return getSqlite().prepare("SELECT * FROM pi_channel_deliveries WHERE id=?").get(id) as Row | undefined;
}

function receipt(row:Row) {
  return {deliveryId:row.id,status:row.state,acceptedParts:row.next_part,...(row.code && {code:row.code})};
}

export function deliveryReceipt(run:AgentRun,id:string) {
  const row = read(id);
  if (!row || row.user_id !== run.userId || row.thread_id !== run.threadId)
    throw new DeliveryError("delivery_not_found");
  return receipt(row);
}

export async function sendToTarget(run:AgentRun,id:string,payload:Exclude<Payload,{kind:"result"}>,signal:AbortSignal) {
  const target = availableTargets(run.userId,run.runtimeInput?.channelAccess).find(b => targetId(b) === id);
  if (!target || !authorized(run,target) || run.status !== "running" || signal.aborted)
    throw new DeliveryError("target_unavailable");
  const op = queue(run.userId,run.threadId,run.id,target,payload);
  await deliver(op,undefined,signal);
  const row = read(op);
  if (!row) throw new DeliveryError("delivery_not_found");
  return receipt(row);
}

export async function deliverReturn(runId:string,replyTo?:string) {
  const row = getSqlite().prepare(`SELECT id FROM pi_channel_deliveries
    WHERE run_id=? AND kind='result'`).get(runId) as {id:string}|undefined;
  if (!row) return false;
  await deliver(row.id,replyTo);
  return true;
}

export function finalAnswer(run: AgentRun) {
  if (run.status !== "completed" || !run.assistantMessageId) return;
  const answer = threadService.getMessageById(run.assistantMessageId,run.userId);
  const meta = answer?.metadata.agent as {runId?:string;runtime?:string} | undefined;
  if (answer?.threadId !== run.threadId || answer.role !== "assistant" ||
      meta?.runtime !== "durable" || meta.runId !== run.id) return;
  return answer.content.trim() || "任务已完成。";
}

const PART_BYTES = 3800;
const FENCE = /^\s*(```|~~~)/;

// Fenced code blocks of one text, as absolute offsets.
function fenceBlocks(text:string) {
  const blocks:{start:number;end:number;marker:string}[] = [];
  let open:{start:number;marker:string} | undefined;
  let offset = 0;
  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (open && open.marker === marker) {
        blocks.push({start:open.start,end:offset+line.length,marker});
        open = undefined;
      } else if (!open) {
        open = {start:offset,marker};
      }
    }
    offset += line.length+1;
  }
  if (open) blocks.push({start:open.start,end:text.length,marker:open.marker});
  return blocks;
}

const byteLength = (text:string) => Buffer.byteLength(text);

// Hard per-inbound-message reply caps. A long answer must not silently lose
// its tail: one slot is kept for a short notice the user can act on.
function replyPartLimit(target:Binding) {
  if (target.channel !== "qq") return undefined;
  return target.kind === "group" ? 5 : 4;
}

export const TRUNCATED_NOTICE = (omitted:number) =>
  `（内容较长：还有 ${omitted} 段未发送，可回桌面查看完整答复。）`;

/** Reply parts for one message, with a visible notice when a platform cap applies. */
export function replyParts(text:string, limit?:number) {
  const parts:{text:string}[] = splitText(text).map(value => ({text:value}));
  if (!limit || parts.length <= limit) return parts;
  const omitted = parts.length-(limit-1);
  return [...parts.slice(0,limit-1),{text:TRUNCATED_NOTICE(omitted)}];
}

const cutWithin = (text:string, limit:number) => {
  let bytes = 0, cut = 0;
  for (const ch of text) {
    const n = byteLength(ch);
    if (bytes+n > limit) break;
    bytes += n;
    cut += ch.length;
  }
  return cut;
};

// Provisional cut for a byte budget: paragraph, then line, then hard boundary.
function boundary(rest:string, cut:number) {
  const window = rest.slice(0,cut);
  const floor = Math.floor(cut*0.4);
  const paragraph = window.lastIndexOf("\n\n");
  const line = window.lastIndexOf("\n");
  return paragraph >= floor ? paragraph+2 : line >= floor ? line+1 : cut;
}

function planCut(rest:string, blocks:ReturnType<typeof fenceBlocks>, limit:number) {
  let at = boundary(rest, cutWithin(rest, limit));
  const straddled = blocks.find(block => at > block.start && at < block.end);
  if (straddled && straddled.start >= Math.floor(at*0.4)) at = straddled.start;
  return { at, inside: blocks.find(block => at > block.start && at < block.end) };
}

/**
 * Split a reply for platforms that cap one message. Cuts prefer a paragraph
 * break, then a line break, never split a UTF-8 character, and never leave a
 * fenced code block half-open: a block that must be cut is closed here and
 * re-opened on the next part, so every part stays readable on its own.
 */
export function splitText(text:string, limit=PART_BYTES) {
  if (byteLength(text) <= limit) return text.trim() ? [text] : [];
  const parts:string[] = [];
  let rest = text;
  while (byteLength(rest) > limit) {
    const blocks = fenceBlocks(rest);
    let plan = planCut(rest, blocks, limit);
    // Closing a straddled fence costs the marker on both sides of the cut.
    if (plan.inside) plan = planCut(rest, blocks, Math.max(512, limit - (plan.inside.marker.length+2)));
    const { at, inside } = plan;
    let head = rest.slice(0,at);
    let tail = rest.slice(at);
    if (inside) {
      head = head.replace(/\s+$/,"")+"\n"+inside.marker+"\n";
      tail = inside.marker+"\n"+tail.replace(/^\n+/,"");
    } else {
      tail = tail.replace(/^\n+/,"");
    }
    if (head.trim()) parts.push(head.trimEnd());
    rest = tail;
  }
  if (rest.trim()) parts.push(rest);
  return parts;
}

async function deliver(id:string,replyTo?:string,signal?:AbortSignal) {
  const db = getSqlite();
  const row = read(id);
  if (!row || row.state !== "pending") return;
  const user = row.user_id;
  const run = agentRunRepository.get(row.run_id);
  const target = liveBinding(user,row.binding_id);
  const fail = (code:string) => {
    db.prepare("UPDATE pi_channel_deliveries SET state='failed',code=?,payload=NULL WHERE id=? AND state='pending'")
      .run(code,id);
  };
  if (!run || run.threadId !== row.thread_id || run.userId !== user || !target || !authorized(run,target))
    return fail("revoked");
  if (row.kind === "result") {
    if (!submittedBy(user,target,run.id)) return fail("missing_source");
    if (run.status === "running" || run.status === "queued") return;
    if (run.status !== "completed") return fail("not_completed");
  } else if (run.status !== "running" && run.status !== "completed") return fail("cancelled");
  const answer = row.kind === "result" ? finalAnswer(run) : undefined;
  if (row.kind === "result") {
    if (!answer) return fail("missing_content");
    const digest = hash(answer);
    if (row.digest && row.digest !== digest) return fail("content_changed");
    if (!row.digest) db.prepare("UPDATE pi_channel_deliveries SET digest=? WHERE id=? AND digest IS NULL").run(digest,id);
    row.digest = digest;
  }
  const port = ports.get(key(user,target));
  if (!port?.ready()) return;
  // QQ replies are passive: derive the exact platform message of this run so
  // delivery survives reconnect and distinguishes A from B. A send to a
  // different binding has no inbox row here and stays active (QQ does not
  // enable active sends). Other channels keep their existing reply semantics.
  if (replyTo === undefined && target.channel === "qq") {
    replyTo = replyTargetForRun(user, row.binding_id, row.thread_id, row.run_id);
  }
  const payload:Payload = row.kind === "result" ? {kind:"result"} : JSON.parse(row.payload!);
  const current = () => {
    if (port.signal.aborted || signal?.aborted || !port.ready()) return false;
    // A platform upload may finish after the source message was removed.
    if (payload.kind === "file") {
      try {
        const {messageId,href} = payload.file;
        const owned = ownedWorkspaceReference({userId:user,threadId:row.thread_id,messageId,href});
        if (owned.root !== run.runtimeInput?.workspaceRoot) return false;
      } catch { return false; }
    }
    const original = agentRunRepository.get(run.id);
    return !!original && original.userId === user && original.threadId === row.thread_id &&
      (original.status === "running" || original.status === "completed") && authorized(original,target);
  };
  let parts: ({text:string}|{attachments:[Attachment]})[];
  if (payload.kind === "file") {
    try {
      const {attachment} = await inspectFile(run,payload.file.href,payload.file);
      if (!attachment) return fail("file_unavailable");
      parts = [{attachments:[attachment]}];
    } catch (error) {
      return fail(error instanceof DeliveryError ? error.message : "file_unavailable");
    }
  } else {
    const text = payload.kind === "result" ? answer : payload.text;
    if (!text) return fail("missing_content");
    row.digest ??= hash(text);
    parts = replyParts(text,replyPartLimit(target));
  }
  const receipts:string[] = JSON.parse(row.receipts);
  for (let i=row.next_part;i<parts.length;i++) {
    if (port.signal.aborted) return;
    if (!current()) return fail("revoked");
    // Commit unknown BEFORE touching the transport. A concurrent submit or
    // process death after handoff must never replay this particular part.
    const claim = db.prepare(`UPDATE pi_channel_deliveries SET state='unknown', code='no_receipt',digest=?
      WHERE id=? AND state='pending' AND next_part=?`).run(row.digest,id,i);
    if (!claim.changes) return;
    const message:OutboundMessage = {
      deliveryId:id+"-"+i,
      target:{kind:target.kind,chatId:target.chatId,topicId:target.topicId},
      ...(i===0 && replyTo ? {replyTo} : {}), ...parts[i], isCurrent:current,
    };
    let result:DeliveryResult;
    try {
      result = await port.send(message);
      // Retry once only on a definite negative acknowledgement explicitly
      // marked safe by the adapter, using the same per-part delivery ID.
      if (result.status === "failed" && result.retryable && current())
        result = await port.send(message);
    } catch { result = {status:"unknown",code:"no_receipt"}; }
    if (result.status === "accepted") receipts.push(result.receiptId ?? "");
    const more = result.status === "accepted" && i+1 < parts.length;
    const state = more ? "pending" : result.status;
    db.prepare(`UPDATE pi_channel_deliveries SET state=?,code=?,receipts=?,next_part=?,
      payload=CASE WHEN ?='pending' THEN payload ELSE NULL END
      WHERE id=? AND state='unknown' AND next_part=?`).run(state,result.status === "accepted" ? null : result.code,
        JSON.stringify(receipts),receipts.length,state,id,i);
    if (!more) return;
  }
}

const errors: Record<string,string> = {
  forbidden:"平台拒绝", revoked:"授权已失效", unbound:"已解绑", cancelled:"任务已取消",
  file_changed:"文件已更改",file_unavailable:"文件已失效",file_too_large:"文件超限",
  session_unavailable:"会话不可用",login_expired:"登录已过期",upload_failed:"上传失败",
  qq_passive_reply_limit:"QQ 被动回复已达上限",
  qq_reply_target_unavailable:"QQ 回复目标不可用",
  qq_reply_expired:"QQ 回复消息已过期",
  qq_rate_limited:"QQ 请求过于频繁",
  qq_unauthorized:"QQ 授权失效",
  qq_active_not_supported:"QQ 主动发送暂未开放",
  qq_attachment_too_large:"QQ 附件超过平台上限",
  qq_upload_failed:"QQ 附件上传失败",
};
export function recentDeliveries(user:number, binding:Binding) {
  const rows = getSqlite().prepare(`SELECT id,kind,state,code,next_part,binding_id FROM pi_channel_deliveries
    WHERE user_id=? AND thread_id=? AND (?=1 OR binding_id=?) AND (code IS NULL OR code!='not_completed')
    ORDER BY rowid DESC LIMIT 5`).all(user,binding.threadId,Number(binding.audience==="owner"),binding.id) as Row[];
  if (!rows.length) return "当前对话还没有投递记录。";
  const states = {pending:"待发",accepted:"平台已接收",unknown:"结果未知，请先核实，勿重发",failed:"发送失败"};
  return rows.map(row => {
    const kind = {file:"文件",result:"原任务答复",text:"文字"}[row.kind];
    const dest = row.binding_id===binding.id ? "本会话" : "目标 "+targetIdFromBinding(row.binding_id).slice(-6);
    const detail = row.state==="failed" && row.code ? "（"+(errors[row.code]??row.code)+"）" : "";
    return row.id.slice(0,6)+" · "+dest+" · "+kind+" · "+states[row.state]+detail+" · 已接收 "+row.next_part+" 段";
  }).join("\n");
}
