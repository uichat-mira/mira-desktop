import type { InboundMessage } from "@ui-chat-mira/pi-channel";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { isAppError } from "@/utils/errors";
import { resolveBinding, type Binding } from "./bindings";
import { recentDeliveries } from "./delivery";
import { submitDecision } from "./approval";
import { commands, help, menuSession, option, permitted, usage, type Option } from "./commands";
import type { ChannelResult, RunControl } from "./host";
import { inboundEvent } from "./inbox";
import { ownerChannelSettings } from "./preset-routes";
import { channelThreadAction } from "./thread-actions";

const shorten = (s: string, n: number) => {
  const chars = Array.from(s.replace(/\s+/g," ").trim());
  return chars.length > n ? chars.slice(0,n-1).join("")+"…" : chars.join("");
};
const threadName = (t: {title:string;workspaceName:string|null}) =>
  shorten(t.title || "未命名对话",35) + " · " + shorten(t.workspaceName || "独立工作区",20);

type Settings = ReturnType<typeof ownerChannelSettings>;
function summary(settings: Settings) {
  const {model,workspaceId} = settings.value;
  const modelName = model ? settings.models.find(m=>m.providerId === model.providerId && m.modelId === model.modelId)?.name
    : "跟随主模型" + (settings.main ? " · " + settings.main.modelId : "");
  const workspace = workspaceId ? settings.workspaces.find(w=>w.id===workspaceId)?.name : "独立工作区";
  return ["智能体 · Mira", "模型 · "+(modelName ?? "已失效"), "工作区 · "+(workspace ?? "已失效"),
    settings.busy ? "任务运行中，结束后可修改" : ""].filter(Boolean).join("\n");
}

export function interact(user: number, binding: Binding, message: InboundMessage,
  event: ReturnType<typeof inboundEvent>, signal: AbortSignal,
  control: (command: RunControl) => Promise<ChannelResult>): ChannelResult | Promise<ChannelResult> | undefined {
  // Replays go straight to the host receipt, without consuming a second choice.
  if (event.read()) return;
  const session = menuSession(user,binding,signal);
  const choice = session.read(message);
  if (!choice) return;
  const writable = resolveBinding(user,binding)?.id === binding.id;
  const owner = binding.audience === "owner";
  function reply(text: string, outcome: ChannelResult["outcome"] = "menu", replyBindingId?: string): ChannelResult {
    if (!event.read()) event.record(binding,outcome);
    return {outcome,interaction:{text},replyBindingId};
  }
  function show(title: string, detail: string, items: Option[]): ChannelResult {
    if (!event.read()) event.record(binding,"menu");
    return {outcome:"menu", interaction:session.show(title,detail,items,message.action?.menuId)};
  }
  if (choice === "ignored" || choice === "unknown") {
    const outcome = choice === "ignored" ? "ignored" : "unsupported";
    event.record(binding,outcome);
    return {outcome};
  }
  if (choice === "expired") return reply("菜单已失效，发送 /menu 重新打开。");
  if (choice === "invalid") return reply("请选择菜单中的编号，或回复 0 退出。");
  const {op,arg,offset:pageOffset} = choice;
  const allowed = (item: Option) => permitted(item.op,owner,writable);
  if (!permitted(op,owner,writable)) return reply(owner ? "当前对话不可用，请发送 /sessions 或 /new。" : "此处无法使用该指令。发送 /help 查看可用操作。");
  const hint = () => reply("用法  " + usage(op));
  function readPage(text: string, outcome: "history" | "menu") {
    const chars = Array.from(text);
    if (!message.action || chars.length <= 100) {
      return reply(chars.length > 1000 ? "…"+chars.slice(-990).join("") : text,outcome);
    }
    const offset = Math.min(pageOffset ?? 0, Math.floor((chars.length-1)/100)*100);
    const items: Option[] = [];
    if (offset > 0) items.push(option(op,{label:"上一页",offset:offset-100}));
    if (offset+100 < chars.length) items.push(option(op,{label:"下一页",offset:offset+100}));
    items.push(option("menu"));
    return show(commands[op].label+" · "+(offset/100+1)+"/"+Math.ceil(chars.length/100),
      chars.slice(offset,offset+100).join(""),items);
  }
  if (arg && !commands[op].usage) return hint();
  const mode = choice.mode ?? (op==="defaults" || arg==="defaults" ? "defaults" : "current");
  const scope = mode === "defaults" ? "新对话默认值" : "当前对话";
  const eventId = message.eventId;
  // WeCom updates are bound to the callback frame, which expires after
  // five seconds. A slow action gets one acknowledgement on its own card.
  // Reading that receipt later must never run the operation a second time.
  function pending(original: string): ChannelResult {
    return show("操作处理中", "可在这里查看结果。", [
      option(op,{label:"查看结果",check:original}),option("menu"),
    ]);
  }
  function withinWindow(work: Promise<ChannelResult>): Promise<ChannelResult> {
    if (!message.action) return work;
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<ChannelResult>(resolve => {
      timer = setTimeout(() => {
        if (signal.aborted || resolveBinding(user,binding)?.id !== binding.id) resolve({outcome:"ignored"});
        else resolve(pending(eventId));
      },3000);
    });
    return Promise.race([work,timeout]).finally(()=>clearTimeout(timer));
  }
  if (choice.decision) return withinWindow(submitDecision(user,binding,event,signal,choice.decision));
  if (choice.check) {
    const receipt = inboundEvent(user,{...binding,accountId:String(user)},choice.check).read();
    if (!receipt || receipt.bindingId !== binding.id || receipt.threadId !== binding.threadId)
      return reply("操作已失效，请发送 /menu。");
    switch (receipt.outcome) {
      case "deciding": case "steering": case "stopping": case "recovering": case "compacting": return pending(choice.check);
      case "compacted": return reply("上下文摘要已更新，原文保留。");
      case "conflict": return reply("对话已变化，请重新操作。");
      case "steered": return reply("已追加到原任务。");
      case "approved": return reply("已批准一次。发送 /进度 查看原任务。");
      case "rejected": return reply("已拒绝。发送 /进度 查看原任务。");
      case "desktop_approval": return reply("请回到桌面确认。");
      case "settled": case "recovered": {
        const run = receipt.runId && agentRunRepository.get(receipt.runId);
        if (!run || run.threadId !== binding.threadId || run.userId !== user) return reply("任务已失效。");
        event.record(binding,"progress",run.id);
        return {outcome:"progress",runId:run.id,runStatus:run.status};
      }
      default: return reply("操作未完成，请在桌面查看。");
    }
  }
  switch (op) {
    case "delivery": return readPage(recentDeliveries(user,binding),"history");
    case "cancel": return reply("已退出菜单。");
    case "help": return readPage(help(owner,writable) + (owner && writable ? "\nall 跨工作区搜索，defaults 修改新对话默认值。" : ""),"menu");
    case "menu":
      return show("Mira", "选择操作", [option("session"),option("sessions"),option("new"),
        option("defaults"),option("task"),option("help")].filter(allowed));
    case "task": {
      const runId = agentRunRepository.findUnsettledDurableRun(binding.threadId,user)?.id ?? null;
      return show("任务控制","操作仅针对打开菜单时的任务",[option("status",{runId}),option("steer",{runId}),
        option("stop",{runId}),option("resume",{runId}),option("menu")]);
    }
    case "steer": case "status": case "stop": case "resume": {
      if (op === "steer" && !arg) return hint();
      const runId = choice.runId;
      if (runId === null && agentRunRepository.findUnsettledDurableRun(binding.threadId,user)) return reply("任务已变化，请重新打开 /task。");
      return withinWindow(control(op === "steer" ? {type:op,content:arg!,runId:runId ?? undefined}
        : {type:op,runId:runId ?? undefined}));
    }
    case "config": case "defaults": case "agent": case "model": case "workspace": {
      if (arg && arg!=="defaults") return hint();
      try {
        const settings = ownerChannelSettings(user,binding,mode);
        if (choice.patch) {
          if (settings.busy) return reply("当前任务运行中，结束后再修改。","busy");
          const saved = getSqlite().transaction(() => {
            if (!event.record(binding,"configured")) return;
            return ownerChannelSettings(user,binding,mode,{...settings.value,...choice.patch});
          }).immediate();
          return saved ? reply("已保存 · "+scope+"\n"+summary(saved),"configured") : {outcome:"ignored"};
        }
        if (op==="config" || op==="defaults") return show(scope, summary(settings),
          [option("agent",{mode}),option("model",{mode}),option("workspace",{mode}),option("menu")]);
        if (op==="agent") return reply(scope+" · 智能体 Mira\n当前仅有 Mira，人格在桌面独立设置。");
        const items: Option[] = op==="model" ?
          [option(op,{mode,label:"跟随主模型",patch:{model:null}}),
            ...settings.models.map(({name,providerId,modelId})=>option(op,{mode,label:name,patch:{model:{providerId,modelId}}}))] :
          [option(op,{mode,label:"独立工作区",patch:{workspaceId:null}}),
            ...settings.workspaces.map(({name,id})=>option(op,{mode,label:name,patch:{workspaceId:id}}))];
        const start = pageOffset ?? 0;
        const page = items.slice(start,start+3);
        if (start) page.push(option(op,{mode,offset:start-3,label:"上一页"}));
        if (start+3 < items.length) page.push(option(op,{mode,offset:start+3,label:"下一页"}));
        page.push(option(mode==="defaults" ? "defaults" : "config",{label:"返回设置"}));
        return show(scope+" · "+commands[op].label,summary(settings),page);
      } catch (error) {
        if (!isAppError(error)) throw error;
        return reply("设置已失效，请重新打开 /menu 选择。","unavailable");
      }
    }
    case "archive":
      if (!choice.confirmed) return show("归档当前对话？","保留历史，归档后可选择其他对话。",
        [option("archive",{confirmed:true,label:"确认归档"}),option("cancel")]);
      break;
    case "rename":
      if (!arg || arg.length > 256) return hint();
      break;
    case "new":
      if (arg && arg.length > 256) return hint();
      break;
    case "history":
      if (arg && !/^(?:[1-9]|1\d|20)$/.test(arg)) return hint();
      break;
  }
  const all = !!arg && /^all(?:\s|$)/i.test(arg);
  const query = (all ? arg?.slice(3).trim() : arg) || undefined;
  const action = op === "sessions" ? choice.threadId ? {type:"select",threadId:choice.threadId} :
    {type:"list",query,all,limit:3,cursor:choice.cursor}
    : op==="session" ? {type:"current"}
    : op==="new" || op==="rename" ? {type:op,title:arg}
    : op==="history" ? {type:op,limit:arg ? Number(arg) : undefined}
    : {type:op};
  const work = channelThreadAction(user,binding,eventId,action,signal).then((result): ChannelResult => {
    switch (result.outcome) {
      case "listed": {
        const previous = choice.previous ?? [];
        const items = result.items.map(t => option("sessions",{threadId:t.id,label:
          (t.current ? "✓ " : "")+shorten(t.title || "未命名对话",19)+" · "+shorten(t.workspaceName || "独立工作区",10)+" · "+t.id.slice(0,6)}));
        if (previous.length) items.push(option("sessions",{arg,cursor:previous.at(-1),previous:previous.slice(0,-1),label:"上一页"}));
        if (result.next) items.push(option("sessions",{arg,cursor:result.next,previous:[...previous,choice.cursor],label:"下一页"}));
        items.push(option("sessions",{arg:all ? query : ("all "+(query ?? "")).trim(),label:all ? "仅当前工作区" : "全部工作区"}));
        return show((all ? "全部工作区" : "当前工作区")+" · 第 "+(previous.length+1)+" 页",
          result.items.length ? "选择要继续的对话" : "没有匹配的对话。可用 /new 新建。",items);
      }
      case "current":
        return show("当前对话",threadName(result.thread),[option("history"),option("config"),option("rename"),
          option("compact"),option("archive"),option("menu")]);
      case "selected": case "created":
        return reply((result.outcome==="selected" ? "已切换到 " : "已新建 ")+threadName(result.thread)+"\n直接发消息继续。",result.outcome,result.thread.bindingId);
      case "renamed": return reply("已改名为 "+result.thread.title,"renamed");
      case "archived": return reply("已归档。用 /sessions 选择对话，或用 /new 新建。","archived",result.bindingId);
      case "history": {
        const lines = result.messages.map(m => (m.role==="user" ? "你" : "Mira")+" · "+
          (m.content || "（无文字）")+(m.truncated ? "…" : ""));
        const text = lines.join("\n\n");
        return readPage(text || "当前对话还没有消息。","history");
      }
      case "compacted": return reply("上下文摘要已更新，原文保留。","compacted");
      case "busy": return reply("任务正在运行，结束后再操作。","busy");
      case "empty": return reply("暂无可压缩的内容。","empty");
      case "conflict": return reply("对话已变化，请重新操作。","conflict");
      case "ignored": return {outcome:"ignored"};
      case "unsupported": return hint();
      default: return reply("操作未完成，请用 /menu 重新选择或检查桌面设置。","unavailable");
    }
  });
  return op === "compact" ? withinWindow(work) : work;
}
