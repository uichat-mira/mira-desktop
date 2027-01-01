import { createHash, randomUUID } from "node:crypto";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { currentLocalChatSession } from "@/services/chujie-observation.service";
import { registerBuiltinTool, type BuiltinScope } from "@/mcp/builtin";
import { connectorSummary, normalizeDiscoveredTools, projectTool, toolResult } from "@/mcp/client";
import type { ToolInvocationContext } from "@/tools/core/definitions";
import { liveBinding } from "../pi-channel/bindings";
import { localOfficeCli, OfficeError, type OfficeCli, type Principal, type Problem, type Data } from "./cli";
import { discover, officeId, officeMethod, operations, requestFor, resultFor, tools, type Operation } from "./operations";

type Robot = { robot:string; user:number; profile:string; bot:string; desktop:number };
type Access = { cli:OfficeCli; who:Principal; allowed:Set<Operation>; controller:AbortController };
type State = Problem | "checking" | "disabled";
const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const source = {id:officeId,displayName:"企业微信办公 WeCom Office"};
const sql = () => getSqlite();
function setting(robot:string) {
  return sql().prepare("SELECT * FROM wecom_office_robots WHERE robot=?").get(robot) as Robot|undefined;
}

export function officeGrantMatches(user:number, binding:string) {
  const route = liveBinding(user,binding);
  return route?.channel==="wecom" && !!sql().prepare(
    "SELECT 1 FROM wecom_office_robots WHERE user=? AND bot=?").get(user,route.instanceId);
}

// A WeCom turn always follows its inbound robot. The desktop default applies
// only to local conversations, never to an unconfigured IM or another robot.
function resolveRobot({userId,threadId,channelAccess}:BuiltinScope) {
  if (channelAccess) {
    const route = liveBinding(userId,channelAccess.id);
    if (route?.channel!=="wecom" || route.threadId!==threadId || route.audience!==channelAccess.audience) return;
    return sql().prepare("SELECT * FROM wecom_office_robots WHERE user=? AND bot=?")
      .get(userId,route.instanceId) as Robot|undefined;
  }
  const local = currentLocalChatSession();
  if (local?.userId!==userId || local.threadId!==threadId) return;
  const bound = sql().prepare("SELECT channel,instance_id FROM pi_channel_bindings WHERE user_id=? AND thread_id=?")
    .get(userId,threadId) as {channel:string;instance_id:string}|undefined;
  if (bound && bound.channel!=="wecom") return;
  const query = "SELECT * FROM wecom_office_robots WHERE user=? AND profile=? AND ";
  return (bound ? sql().prepare(query+"bot=?").get(userId,local.profileId,bound.instance_id)
    : sql().prepare(query+"desktop=1").get(userId,local.profileId)) as Robot|undefined;
}

function failure(e:unknown):Problem {
  return e instanceof OfficeError ? e.code : "unavailable";
}

export function createOffice(open = localOfficeCli) {
  // Legacy private-chat grants must never silently become robot-wide settings.
  sql().exec("CREATE TABLE IF NOT EXISTS wecom_office_robots (" +
    "robot TEXT PRIMARY KEY, bot TEXT UNIQUE NOT NULL, user INTEGER NOT NULL," +
    "profile TEXT NOT NULL REFERENCES browser_profile_identities(profile_id) ON DELETE CASCADE, desktop INTEGER NOT NULL);" +
    "CREATE UNIQUE INDEX IF NOT EXISTS wecom_office_desktop ON wecom_office_robots(user,profile) WHERE desktop=1;" +
    "CREATE TABLE IF NOT EXISTS wecom_office_writes (" +
    "id TEXT PRIMARY KEY, status TEXT NOT NULL, schedule_id TEXT, created_at INTEGER NOT NULL);");
  const accounts = new Map<string,Access>();
  const pending = new Map<string,AbortController>();
  const problems = new Map<string,State>();
  const registered = new Map<Operation,()=>void>();
  let revision = randomUUID();

  function stop(robot:string, reason:State) {
    pending.get(robot)?.abort();
    pending.delete(robot);
    const previous = accounts.get(robot);
    accounts.delete(robot);
    previous?.controller.abort();
    if (reason==="disabled") problems.delete(robot);
    else problems.set(robot,reason);
    if (previous) publish();
  }
  function ready(g:Robot) {
    const active = accounts.get(g.robot);
    if (active && (active.who.bot!==g.bot || active.cli.current?.()===false)) {
      stop(g.robot,"unauthorized");
      return;
    }
    return active;
  }
  function view(user:number, profile:string, robot:string) {
    const g = setting(robot);
    if (!g || g.user!==user || g.profile!==profile) return {enabled:false,state:"disabled",tools:[]};
    const active = ready(g);
    return {enabled:true, state:active ? "ready" : problems.get(robot) ?? "unavailable", desktop:!!g.desktop,
      version:active?.cli.version,tools:active ? [...active.allowed] : []};
  }

  async function invoke(tool:Operation, context:ToolInvocationContext) {
    const reply = (value:unknown,isError=false) => toolResult(officeId,tool,{
      content:[{type:"text",text:JSON.stringify(value)}],isError,
    });
    function resolve() {
      const run = context.turnId && agentRunRepository.get(context.turnId);
      if (!run || !run.runtimeInput?.durableCandidate || run.status!=="running" ||
          run.userId!==context.userId || run.threadId!==context.threadId) return;
      return resolveRobot({userId:run.userId,threadId:run.threadId,channelAccess:run.runtimeInput.channelAccess});
    }
    const g = resolve();
    const active = g && ready(g);
    if (!g || !active || !active.allowed.has(tool)) return reply({error:"revoked"},true);
    const {cli,who} = active;
    const signal = AbortSignal.any([active.controller.signal,context.signal]);
    const current = () => !signal.aborted && active.allowed.has(tool) &&
      resolve()?.robot===g.robot && ready(g)===active;
    if (!current()) return reply({error:"revoked"},true);
    let body:Data;
    try { body = requestFor(tool,context.args,who); }
    catch { return reply({error:"invalid_parameters"},true); }
    const create = tool==="wecom_schedule_create";
    const key = digest([g.user,who,body]);
    const uncertain = () => reply({status:"unknown",operation:key.slice(0,12),begin_time:body.begin_time,
      end_time:body.end_time, subject:body.subject, check:"Use wecom_schedule_list to reconcile this window. Do not create again."},true);
    let submitted = false;
    let verified = false;
    try {
      const principal = await cli.verify(signal);
      if (principal.bot!==who.bot || principal.owner!==who.owner) throw new OfficeError("mismatch");
      if (!current()) return reply({error:"revoked"},true);
      verified = true;
      if (create) {
        // Claim before handoff, including across process restarts and approval
        // callbacks. Retain only a digest and the provider's identifier.
        const claim = sql().prepare("INSERT OR IGNORE INTO wecom_office_writes(id,status,created_at) VALUES(?,'unknown',?)")
          .run(key,Date.now());
        if (!claim.changes) {
          const previous = sql().prepare("SELECT schedule_id FROM wecom_office_writes WHERE id=?").get(key) as {schedule_id:string|null};
          return previous.schedule_id ? reply({schedule_id:previous.schedule_id,already_created:true}) : uncertain();
        }
        submitted = true;
      }
      const data = await cli.call(officeMethod[tool],body,signal);
      const result = resultFor(tool,data,who);
      if (create && "schedule_id" in result) {
        sql().prepare("UPDATE wecom_office_writes SET status='accepted',schedule_id=? WHERE id=?").run(result.schedule_id,key);
      }
      if (!current()) return reply({error:"revoked"},true);
      return reply(result);
    } catch (e) {
      const code = failure(e);
      if (submitted && code!=="denied") return uncertain();
      if (submitted) sql().prepare("DELETE FROM wecom_office_writes WHERE id=? AND status='unknown'").run(key);
      if (accounts.get(g.robot)===active && code==="denied" && verified) {
        // Losing a single capability must not take unrelated reads offline.
        const drop = (op:Operation) => active.allowed.delete(op);
        drop(tool);
        if (tool==="wecom_schedule_list") drop("wecom_schedule_get");
        if (!active.allowed.has("wecom_schedule_get")) drop("wecom_schedule_create");
        if (!active.allowed.size) stop(g.robot,"denied");
        else publish();
      } else if (accounts.get(g.robot)===active && ["mismatch","unauthorized","missing","denied","version"].includes(code)) stop(g.robot,code);
      return reply({error:code, action:"Check WeCom Office in Channels. Do not use shell or another identity."},true);
    }
  }

  // Stable tool names for Skills and tool_search. Selection is always derived
  // from the host run, never from a model argument or the system CLI account.
  function publish() {
    revision = randomUUID();
    const summary = connectorSummary("企业微信办公 WeCom Office。使用当前机器人在企微获得的授权。self 是办公授权人，可能与发消息的人不同。用 tool_search 查询操作，创建日程沿用宿主审批。");
    for (const name of operations) {
      if (![...accounts.values()].some(a=>a.allowed.has(name))) {
        registered.get(name)?.();
        registered.delete(name);
        continue;
      }
      if (registered.has(name)) continue;
      const read = name!=="wecom_schedule_create";
      const [tool] = normalizeDiscoveredTools(officeId,[{name,...tools[name],
        annotations:{readOnlyHint:read,destructiveHint:false,idempotentHint:read,openWorldHint:true}}]);
      const definition = projectTool(source,tool,summary);
      registered.set(name,registerBuiltinTool({
        binding:() => revision,
        visible:scope => {
          const g = resolveRobot(scope);
          return !!g && !!ready(g)?.allowed.has(name);
        },
        implementation:{definition,execute:context=>invoke(name,context)},
      }));
    }
  }

  function clearDesktop(user:number,profile:string) {
    sql().prepare("UPDATE wecom_office_robots SET desktop=0 WHERE user=? AND profile=?").run(user,profile);
  }
  async function connect(user:number, profile:string, robot:string, desktop?:boolean, restore?:Robot) {
    stop(robot,"checking");
    const controller = new AbortController();
    const {signal} = controller;
    pending.set(robot,controller);
    try {
      const cli = await open(robot,signal);
      const who = await cli.verify(signal);
      if (restore && restore.bot!==who.bot) throw new OfficeError("mismatch");
      const allowed = await discover(cli,who,signal);
      signal.throwIfAborted();
      const previous = setting(robot);
      if (restore && !previous) throw new OfficeError("unauthorized");
      if (sql().prepare("SELECT 1 FROM wecom_office_robots WHERE bot=? AND robot<>?").get(who.bot,robot))
        throw new OfficeError("mismatch");
      const first = !sql().prepare("SELECT 1 FROM wecom_office_robots WHERE user=? AND profile=?").get(user,profile);
      const useDesktop = desktop ?? (previous ? !!previous.desktop : first);
      sql().transaction(()=>{
        if (useDesktop) clearDesktop(user,profile);
        sql().prepare("INSERT INTO wecom_office_robots(robot,bot,user,profile,desktop) VALUES(?,?,?,?,?) "+
          "ON CONFLICT(robot) DO UPDATE SET bot=excluded.bot, desktop=excluded.desktop")
          .run(robot,who.bot,user,profile,Number(useDesktop));
      })();
      accounts.set(robot,{cli,who,allowed,controller});
      problems.delete(robot);
      publish();
    } catch (e) {
      if (!signal.aborted) {
        stop(robot,failure(e));
        if (!setting(robot)) {
          problems.delete(robot);
          return {enabled:false,state:failure(e),tools:[]};
        }
      }
    } finally {
      if (pending.get(robot)===controller) pending.delete(robot);
    }
    return view(user,profile,robot);
  }

  function invalidate(robot:string) {
    stop(robot,"disabled");
    // Messaging-only hosts do not initialize browser profile storage.
    if (setting(robot)) sql().prepare("DELETE FROM wecom_office_robots WHERE robot=?").run(robot);
  }
  async function update(user:number, profile:string, robot:string, enabled:boolean, desktop?:boolean) {
    const current = setting(robot);
    if (current && (current.user!==user || current.profile!==profile)) throw new OfficeError("denied");
    if (!enabled) {
      invalidate(robot);
    } else if (current && desktop!==undefined && ready(current)) {
      sql().transaction(()=>{
        if (desktop) clearDesktop(user,profile);
        sql().prepare("UPDATE wecom_office_robots SET desktop=? WHERE robot=?").run(Number(desktop),robot);
      })();
      revision = randomUUID();
    } else return connect(user,profile,robot,desktop);
    return view(user,profile,robot);
  }
  async function start() {
    const enabled = sql().prepare("SELECT * FROM wecom_office_robots").all() as Robot[];
    await Promise.all(enabled.map(g=>connect(g.user,g.profile,g.robot,undefined,g)));
  }
  function close() {
    for (const robot of [...pending.keys(),...accounts.keys()]) stop(robot,"disabled");
  }
  return {start,view,update,invalidate,close};
}
