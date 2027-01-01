import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { hasActiveDurableChat } from "@/agent/durable-runtime/chat-transport";
import { getDb, getSqlite } from "@/db";
import { threadRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { afterWorkspaceThread } from "@/db/repositories/remote-workspace-thread.repository";
import { chatWorkspaces, messages, threads } from "@/db/schema";
import { isAppError } from "@/utils/errors";
import { threadService } from "@/services/thread.service";
import { bindThread, ownerNavigation, resolveBinding, type Binding } from "./bindings";
import { inboundEvent, type Outcome } from "./inbox";
import { newChannelThread } from "./presets";

const id = z.string().trim().min(1).max(512);
const limit = z.number().int().min(1).max(20).optional();
const title = z.string().trim().min(1).max(256);
const actions = z.discriminatedUnion("type", [
  z.object({type:z.literal("list"), query:title.optional(), all:z.boolean().optional(), limit,
    cursor:z.object({updatedAt:id, id}).optional()}).strict(),
  z.object({type:z.literal("select"), threadId:id}).strict(),
  z.object({type:z.literal("current")}).strict(),
  z.object({type:z.literal("history"), limit}).strict(),
  z.object({type:z.literal("new"), title:title.optional()}).strict(),
  z.object({type:z.literal("rename"), title}).strict(),
  z.object({type:z.literal("archive")}).strict(),
  z.object({type:z.literal("compact")}).strict(),
]);
type Action = z.infer<typeof actions>;

// Use the same (updatedAt, id) cursor as Desktop. Filter before LIMIT so
// reserved or read-only rows cannot leak through counts, cursors or titles.
function page(user: number, binding: Binding, workspace: string | null,
  action: Extract<Action, {type:"list"}>, exact?: string) {
  const size = action.limit ?? 8;
  const rows = getDb().select({
    id: threads.id, title: threads.title, updatedAt: threads.updatedAt,
    workspaceId: threads.workspaceId, workspaceName: chatWorkspaces.name,
  }).from(threads).leftJoin(chatWorkspaces, eq(threads.workspaceId, chatWorkspaces.id))
    .where(and(
      eq(threads.userId, user), eq(threads.status, "active"), eq(threads.temporary, false), isNull(threads.knowledgeBaseId),
      or(isNull(threads.workspaceId), and(eq(chatWorkspaces.userId, user),
        eq(chatWorkspaces.status, "active"), sql`length(trim(${chatWorkspaces.rootPath})) > 0`)),
      sql`NOT EXISTS (SELECT 1 FROM pi_channel_group_threads WHERE thread_id = ${threads.id})`,
      exact ? eq(threads.id, exact) : undefined,
      action.all ? undefined : workspace ? eq(threads.workspaceId, workspace) : isNull(threads.workspaceId),
      action.query ? sql`instr(lower(${threads.title}),lower(${action.query})) > 0` : undefined,
      action.cursor ? afterWorkspaceThread(action.cursor) : undefined,
    )).orderBy(desc(threads.updatedAt), desc(threads.id)).limit(size + 1).all();
  const items = rows.slice(0,size).map(row => ({...row, current:row.id === binding.threadId}));
  const last = items.at(-1);
  return {items, next:rows.length > size && last ? {updatedAt:last.updatedAt, id:last.id} : undefined};
}

function describe(user: number, binding: Binding) {
  const [thread] = page(user,binding,null,{type:"list", all:true},binding.threadId).items;
  const run = agentRunRepository.findUnsettledDurableRun(binding.threadId,user);
  return {...thread, bindingId:binding.id, runId:run?.id, runStatus:run?.status};
}

function recent(thread: string, size = 6) {
  return getDb().select({
    id:messages.id, role:messages.role, createdAt:messages.createdAt,
    content:sql<string>`substr(${messages.content},1,1200)`,
    truncated:sql<number>`length(${messages.content}) > 1200`,
  }).from(messages).where(and(eq(messages.threadId,thread),
    or(eq(messages.role,"assistant"),eq(messages.role,"user"))))
    .orderBy(desc(messages.createdAt),sql`rowid desc`).limit(size).all().reverse();
}

// No transport may supply an owner flag. The caller supplies the authenticated
// receipt and original platform event ID, including for an interactive callback.
export async function channelThreadAction(user: number, receipt: Binding, eventId: string, input: unknown, signal?: AbortSignal) {
  const live = ownerNavigation(user,receipt);
  if (!eventId.trim() || signal?.aborted || !live || live.id !== receipt.id || live.threadId !== receipt.threadId)
    return {outcome:"ignored"} as const;
  const event = inboundEvent(user,{...live,accountId:String(user)},eventId);
  const duplicate = {outcome:"ignored", replayed:true} as const;
  if (event.read()) return duplicate;
  const result = actions.safeParse(input);
  const fail = (outcome: "unavailable" | "busy" | "unsupported" | "empty" | "stale") =>
    event.record(live,outcome) ? {outcome} : duplicate;
  if (!result.success) return fail("unsupported");
  const action = result.data;
  const {threadId} = live;
  const current = () => !signal?.aborted && resolveBinding(user,live)?.id === live.id;
  const navigating = action.type === "new" || action.type === "select" || action.type === "list";
  if (!navigating && !current()) return fail("stale");
  const busy = () => hasActiveDurableChat(threadId,user);
  if (action.type === "compact") return compact(user,live,event,current,busy);
  const record = (outcome: Outcome) => {
    if (!event.record(live,outcome)) throw Error("Duplicate thread operation in exclusive transaction");
  };
  try {
    return getSqlite().transaction(() => {
      if (event.read()) return duplicate;
      if (ownerNavigation(user,live)?.id !== live.id || (!navigating && !current())) return fail("stale");
      switch (action.type) {
        case "list": {
          const workspace = threadRepository.findById(threadId,user)!.workspaceId;
          const data = page(user,live,workspace,action);
          record("listed");
          return {outcome:"listed", ...data} as const;
        }
        case "current":
          record("current");
          return {outcome:"current", thread:describe(user,live)} as const;
        case "history":
          record("history");
          return {outcome:"history",messages:recent(threadId,action.limit)} as const;
        case "new":
        case "select": {
          const target = action.type === "new" ? newChannelThread(user,live,true,action.title).id : action.threadId;
          const {channel, instanceId, kind, chatId, senderId, topicId} = live;
          const next = bindThread(user,{channel, instanceId, kind, chatId, senderId, topicId, threadId:target, asOwner:true});
          const outcome = action.type === "new" ? "created" : "selected";
          record(outcome);
          return {outcome,thread:describe(user,next)} as const;
        }
        case "rename":
          if (!threadService.updateThread(threadId,user,{title:action.title})) return fail("unavailable");
          record("renamed");
          return {outcome:"renamed",thread:describe(user,live)} as const;
        case "archive":
          if (busy()) return fail("busy");
          if (!threadService.archiveThread(threadId,user)) return fail("unavailable");
          // Rotate the receipt so old callbacks stay invalid even after Desktop restores this thread.
          const bindingId = randomUUID();
          getSqlite().prepare("UPDATE pi_channel_bindings SET id=? WHERE id=? AND user_id=?").run(bindingId,live.id,user);
          record("archived");
          return {outcome:"archived", bindingId} as const;
      }
    }).immediate();
  } catch (error) {
    if (!isAppError(error)) throw error;
    return fail("unavailable");
  }
}

const compacting = new Set<string>();
async function compact(user: number, binding: Binding, event: ReturnType<typeof inboundEvent>,
  current: () => boolean, busy: () => boolean) {
  const id = binding.threadId;
  const outcome = busy() || compacting.has(id) ? "busy" : recent(id,1).length ? "compacting" : "empty";
  if (!event.record(binding,outcome)) return {outcome:"ignored",replayed:true} as const;
  if (outcome !== "compacting") return {outcome} as const;
  compacting.add(id);
  try {
    const summary = await threadService.generateContextSummary(id,user,() => current() && !busy());
    const result = summary?.contextSummary ? "compacted" : "conflict";
    event.finish(result);
    return {outcome:current() ? result : "ignored"} as const;
  } catch {
    event.finish("unavailable");
    return {outcome:current() ? "unavailable" : "ignored"} as const;
  } finally {
    compacting.delete(id);
  }
}
