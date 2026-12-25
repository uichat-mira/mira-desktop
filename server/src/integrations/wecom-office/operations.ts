import { z } from "zod";
import type { Data, Method, OfficeCli, Principal } from "./cli";
import { OfficeError } from "./cli";

export const officeId = "builtin~wecom-office";
export const officePrefix = "mcp:" + officeId + ":tool:";
export const officeMethod = {
  wecom_contact_search: "contact.users.search",
  wecom_schedule_free: "calendar.schedules.free.list",
  wecom_schedule_list: "calendar.schedules.list",
  wecom_schedule_get: "calendar.schedules.get",
  wecom_schedule_create: "calendar.schedules.create",
} as const satisfies Record<string, Method>;
export type Operation = keyof typeof officeMethod;
export const operations = Object.keys(officeMethod) as Operation[];

const member = { type: "string", minLength: 1, maxLength: 128 };
const time = { type: "string", description: "YYYY-MM-DD HH:mm:ss, Asia/Shanghai" };
const period = { begin_time: time, end_time: time };
const people = { type:"array", items: member, minItems:1, maxItems:20,
  description:"Exact userid values from WeCom contact search after resolving ambiguous matches. self means the bot's Office authorizer, who may differ from the message sender." };
const spec = (description:string, properties:Data, required = Object.keys(properties)) =>
  ({description, inputSchema:{type:"object", properties, required, additionalProperties:false}});
export const tools = {
  wecom_contact_search: spec("企业微信通讯录找人。按姓名或别名返回可见同事，重名先询问用户。Search WeCom contacts.",{keyword:member}),
  wecom_schedule_free: spec("查询企业微信日程共同空闲时段。Check WeCom free/busy.",{...period,userids:people}),
  wecom_schedule_list: spec("按时段查企业微信日程，创建结果不明时先核对主题、起止时间和参与人。List WeCom schedules.",period),
  wecom_schedule_get: spec("按返回的日程标识回查企业微信日程。Get a WeCom schedule.",{schedule_id:member}),
  wecom_schedule_create: spec("按明确指令新建企业微信日程，可邀请已确认的同事。只建一次。创建后用 schedule_id 回查，结果不明时按时段查，勿重试。Create a WeCom schedule.",{
    subject:member, ...period, userids:people,
  },["subject","begin_time","end_time"]),
};

const id = z.string().regex(/^[\w.@+-]{1,128}$/);
const date = z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/).refine(s => {
  const value = new Date(s.replace(" ","T")+"Z");
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0,19).replace("T"," ") === s;
});
const range = z.object({begin_time:date,end_time:date});
const label = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const users = z.array(id).min(1).max(20);
export function requestFor(tool: Operation, args: Data, who: Principal) {
  const map = (s:string) => s === "self" ? who.owner : s;
  if (tool === "wecom_contact_search") return {keywords:[z.object({keyword:label}).strict().parse(args).keyword]};
  if (tool === "wecom_schedule_get") return {schedule_ids:[z.object({schedule_id:id}).strict().parse(args).schedule_id]};
  if (tool === "wecom_schedule_list") range.strict().parse(args);
  const {begin_time,end_time} = range.parse(args);
  if (begin_time >= end_time) throw new OfficeError("invalid");
  const window = {begin_time,end_time};
  if (tool === "wecom_schedule_free") {
    const input = range.extend({userids:users}).strict().parse(args);
    return {...window,userids:input.userids.map(map)};
  }
  if (tool === "wecom_schedule_list") return window;
  const input = range.extend({subject:label,userids:users.optional()}).strict().parse(args);
  const attendees = [...new Set((input.userids ?? []).map(map))].sort((a, b) => a.localeCompare(b)).map(userid => ({userid}));
  return {...window, subject:input.subject, ...(attendees.length && {attendees}),
    timezone:{timezone_id:"Asia/Shanghai"},allow_self_join:false, reminders:{is_remind:false}};
}

// Keep business fields only. The CLI can append credentials metadata, CLI
// instructions, URLs, internal headers or identity context to any response.
const fields = (rows:unknown, keys:string[]) => Array.isArray(rows) ? rows.slice(0,50).map(item =>
  Object.fromEntries(keys.filter(k => typeof item?.[k] === "string" || typeof item?.[k] === "number" ||
    (Array.isArray(item?.[k]) && item[k].every((v:unknown) => typeof v === "string"))).map(k => [k,item[k]]))) : [];
export function resultFor(tool: Operation, raw:Data, who:Principal) {
  // WeCom lists the organizer even for a personal event without invitations.
  const members = (rows:unknown, keys:string[]) => fields(rows,keys).map(person =>
    person.userid === who.owner ? {...person,userid:"self"} : person);
  switch (tool) {
    case "wecom_contact_search": return {users:members(raw.users,["userid","name","alias","position","departments"])};
    case "wecom_schedule_free": return {slots:fields(raw.slots,["begin_time","end_time","available_count"])};
    case "wecom_schedule_create": return {schedule_id:id.parse(raw.schedule_id)};
    default: return {schedules:fields(raw.schedule_list,["schedule_id","subject","begin_time","end_time","location","creator_name"])
      .map((schedule,index) => ({...schedule, attendees:members((raw.schedule_list as Data[])[index].attendees,["name","userid"])}))};
  }
}

export function approvalSummary(tool: string, input: Data) {
  if (tool === "wecom_contact_search") return "企微查找成员 · " + input.keyword;
  if (tool === "wecom_schedule_get") return "企微回查日程 · " + input.schedule_id;
  if (!String(input.begin_time).endsWith(":00") || !String(input.end_time).endsWith(":00")) return;
  const times = String(input.begin_time).slice(0,16) + " 至 " + String(input.end_time).slice(0,16);
  if (tool === "wecom_schedule_list") return "企微查询日程 · " + times;
  const users = input.userids as string[] | undefined;
  if (tool === "wecom_schedule_free" && users?.length===1 && users[0]==="self") return "企微查授权人闲忙 · " + times;
  // Use the desktop when an invitation or an exact second cannot be shown safely.
  if (tool === "wecom_schedule_create" && !users) return "企微新建日程（不邀请）· " + input.subject + " · " + times;
}

// Schema discovery tells us which commands exist. Only a live read establishes
// read access. There is no permissions-list method or non-mutating write probe.
export async function discover(cli:OfficeCli, who:Principal, signal:AbortSignal) {
  const catalog = await cli.methods(signal);
  const available = new Set<Operation>();
  const stamp = (minutes:number) => new Date(Date.now()+8*3600_000+minutes*60000).toISOString().slice(0,19).replace("T"," ");
  const window = {begin_time:stamp(10),end_time:stamp(41)};
  const probes = [
    ["wecom_contact_search",{keywords:["MiraCheck"+Date.now()]}],
    ["wecom_schedule_list",window],
    ["wecom_schedule_free",{...window,userids:[who.owner]}],
  ] as const;
  for (const [tool,body] of probes) {
    if (!catalog.has(officeMethod[tool])) continue;
    try {
      await cli.call(officeMethod[tool],body,signal);
      available.add(tool);
    } catch (error) {
      if (!(error instanceof OfficeError && error.code === "denied")) throw error;
    }
  }
  if (available.has("wecom_schedule_list") && catalog.has(officeMethod.wecom_schedule_get)) {
    available.add("wecom_schedule_get");
    if (catalog.has(officeMethod.wecom_schedule_create)) available.add("wecom_schedule_create");
  }
  if (!available.size) throw new OfficeError("denied");
  return available;
}
