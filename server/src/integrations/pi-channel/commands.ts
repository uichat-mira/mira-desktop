import { randomUUID } from "node:crypto";
import type { ChannelMenu, InboundMessage } from "@ui-chat-mira/pi-channel";
import type { Decision } from "./approval";
import type { Binding } from "./bindings";
import type { Selection } from "./presets";
import type { RemoteWorkspaceThreadCursor } from "@/db/repositories/remote-workspace-thread.repository";

interface Definition {
  label: string;
  aliases: string[];
  access: "all" | "owner" | "navigate" | "run";
  usage?: string;
}

const define = (label: string, access: Definition["access"], aliases: string[], usage?: string): Definition =>
  ({ label, access, aliases, usage });

// Both the text parser and menu buttons name these operations. Never derive
// operations from ordinary chat text, or accept a serialized action from IM.
export const commands = {
  menu: define("主菜单", "all", ["m","菜单"]),
  help: define("使用帮助", "all", ["帮助"]),
  sessions: define("对话列表", "navigate", ["对话列表"], "[all] [搜索词]"),
  session: define("当前对话", "owner", ["当前对话"]),
  new: define("新建对话", "navigate", ["新建"], "[标题]"),
  history: define("最近历史", "owner", ["历史"], "[1-20]"),
  rename: define("改名", "owner", ["改名"], "新标题"),
  archive: define("归档", "owner", ["归档"]),
  compact: define("压缩上下文", "owner", ["压缩"]),
  config: define("当前设置", "owner", ["设置"]),
  defaults: define("新对话默认值", "owner", ["preset","默认值"]),
  agent: define("智能体", "owner", ["智能体"], "[defaults]"),
  model: define("模型", "owner", ["模型"], "[defaults]"),
  workspace: define("工作区", "owner", ["工作区"], "[defaults]"),
  task: define("任务控制", "run", ["任务"]),
  delivery: define("投递记录", "run", ["投递"]),
  status: define("进度", "run", ["进度"]),
  stop: define("停止", "run", ["停止"]),
  resume: define("恢复", "run", ["恢复"]),
  steer: define("追加指令", "run", ["追加"], "指令内容"),
  cancel: define("退出菜单", "all", ["取消","退出"]),
};
export type Op = keyof typeof commands;
const keys = Object.keys(commands) as Op[];
const names = new Map(keys.flatMap(op => [op,...commands[op].aliases].map(name => [name,op] as const)));
export function permitted(op: Op, owner: boolean, writable: boolean) {
  switch (commands[op].access) {
    case "all": return true;
    case "navigate": return owner;
    case "owner": return owner && writable;
    case "run": return writable;
  }
}
export function usage(op: Op) {
  return ["/" + op, commands[op].usage].filter(Boolean).join(" ");
}
export function help(owner: boolean, writable: boolean) {
  return keys.filter(op => permitted(op,owner,writable))
    .map(op => usage(op) + "  " + commands[op].label).join("\n");
}

export type Choice = {
  op: Op;
  arg?: string;
  mode?: "current" | "defaults";
  offset?: number;
  cursor?: RemoteWorkspaceThreadCursor;
  previous?: (RemoteWorkspaceThreadCursor | undefined)[];
  threadId?: string;
  confirmed?: boolean;
  decision?: Decision;
  check?: string;
  runId?: string | null;
  patch?: Partial<Selection>;
};
export type Option = Choice & {label: string};
export const option = (op: Op, extra: Partial<Option> = {}): Option => ({op,label:commands[op].label,...extra});
type Menu = {bindingId: string; expires: number; view: ChannelMenu; choices: Option[]};
export const menuLifetimeMs = 10 * 60_000;
const connections = new WeakMap<AbortSignal, Map<string,Menu>>();

export function menuSession(user: number, binding: Binding, signal: AbortSignal) {
  let sessions = connections.get(signal);
  if (!sessions) connections.set(signal,sessions = new Map());
  const {channel,instanceId,kind,chatId,topicId,senderId} = binding;
  const key = JSON.stringify([user,channel,instanceId,kind,chatId,topicId,senderId]);
  const native = channel === "wecom" || channel === "feishu";
  return {
    read(message: InboundMessage): Choice | "ignored" | "expired" | "invalid" | "unknown" | undefined {
      const menu = sessions.get(key);
      const text = message.text?.trim() ?? "";
      const click = message.action;
      if (click) {
        if (!native || !menu || menu.view.id !== click.menuId) return "ignored";
        const index = menu.view.buttons.findIndex(button => button.key === click.key);
        if (index < 0) return "ignored";
        sessions.delete(key);
        return menu.bindingId !== binding.id || Date.now() >= menu.expires ? "expired" : menu.choices[index];
      }
      // Numeric menu positions cannot approve anything. iLink decisions require
      // an exact, standalone command with the nonce of the displayed request.
      const decision = /^\/(批准|拒绝|approve|reject)\s+([a-f0-9]{10})$/iu.exec(text);
      if (decision) {
        if (native || !message.standaloneText || message.attachments?.length) return "unknown";
        const allow = /^(批准|approve)$/i.test(decision[1]);
        const item = menu?.choices.find(c => c.decision?.code === decision[2].toLowerCase() && c.decision.allow === allow);
        if (!menu || !item || menu.bindingId !== binding.id || Date.now() >= menu.expires) return "expired";
        sessions.delete(key);
        return item;
      }
      if (!native && menu && !message.attachments?.length && /^\d+$/.test(text)) {
        if (menu.bindingId !== binding.id || Date.now() >= menu.expires) {
          sessions.delete(key);
          return "expired";
        }
        if (text === "0") {
          sessions.delete(key);
          return {op:"cancel"};
        }
        const choice = menu.choices[Number(text)-1];
        if (choice?.decision) return "unknown";
        if (!choice) return "invalid";
        sessions.delete(key);
        return choice;
      }
      sessions.delete(key);
      if (!text.startsWith("/")) return;
      if (message.attachments?.length) return "unknown";
      const [word] = text.split(/\s+/,1);
      const op = names.get(word.slice(1).toLowerCase());
      if (!op) return "unknown";
      return {op,arg:text.slice(word.length).trim() || undefined};
    },
    show(title: string, detail: string, choices: Option[], menuId?: string) {
      // A delayed update on an earlier card cannot take over a newer menu.
      if (sessions.has(key)) return {text:choices[0]?.decision
        ? "操作等待确认，请发送 /进度 查看。" : [title,detail].filter(Boolean).join("\n")};
      const view: ChannelMenu = {
        id: menuId ?? randomUUID(), title, detail,
        buttons: choices.map(({label}) => ({label,key:randomUUID()})),
      };
      if (sessions.size >= 512) {
        for (const [k,v] of sessions) if (v.expires <= Date.now()) sessions.delete(k);
        if (sessions.size >= 512) sessions.delete(sessions.keys().next().value!);
      }
      const decision = choices[0]?.decision;
      const expires = decision?.expires ?? Date.now()+menuLifetimeMs;
      sessions.set(key,{bindingId:binding.id, expires, view, choices});
      if (!native && decision) {
        return {text: [title,detail,"/批准 "+decision.code,"/拒绝 "+decision.code].join("\n")};
      }
      const text = [title,detail,...choices.map((item,i)=> (i+1)+". "+item.label),
        "回复编号选择，0 退出 · 10 分钟内有效"].filter(Boolean).join("\n");
      return native ? {text:[title,detail].filter(Boolean).join("\n"), menu:view} : {text};
    },
  };
}
