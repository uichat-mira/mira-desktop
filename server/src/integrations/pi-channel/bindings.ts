import { newChannelThread } from "./presets";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { MemoryAudience } from "@/memory/memory-access.js";
import { getSqlite } from "@/db";
import { chatWorkspaceRepository, threadRepository, userRepository } from "@/db/repositories";
import { privateAgentWorkspaceService } from "@/services/agent-workspace.service.js";
import { threadService } from "@/services/thread.service.js";
import { badRequest, notFound } from "@/utils/route-errors.js";

const id = z.string().min(1).max(512).refine(value => value === value.trim() && !value.includes("\0"));
export const addressSchema = z.object({
  channel: z.enum(["wecom", "weixin", "feishu", "qq"]), instanceId: id,
  kind: z.enum(["direct", "group"]), chatId: id, topicId: id.optional(), senderId: id,
}).strict();
// A stored group route has no member key. Inbound events must still carry a real sender.
export const bindingSchema = addressSchema.extend({
  senderId: z.union([id, z.literal("")]).default(""), threadId: id, asOwner: z.boolean().optional(),
});
export type Address = z.infer<typeof addressSchema>;
export type Binding = Address & { id: string; threadId: string; remoteApproval: boolean; audience: "owner" | "guest" | "group" };

// Persist only the receipt's binding identity and audience. The sender and
// platform identifiers are unnecessary in a model run.
export type ChannelAccess = Pick<Binding, "id" | "audience">;

export function isSharedAudience(access?: ChannelAccess) {
  return access !== undefined && access.audience !== "owner";
}

export function currentConversationRoot(userId: number, threadId: string, access?: ChannelAccess) {
  return isSharedAudience(access)
    ? privateAgentWorkspaceService.get(threadId, userId)
    : threadService.getEffectiveAgentWorkspaceRoot(threadId, userId);
}

export function ensureConversationRoot(userId: number, threadId: string, access?: ChannelAccess) {
  return isSharedAudience(access)
    ? privateAgentWorkspaceService.ensure({ userId, threadId })
    : threadService.ensureEffectiveAgentWorkspaceRoot(threadId, userId);
}

export function initializeChannelTables() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS pi_channel_defaults (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL, instance_id TEXT NOT NULL, settings TEXT NOT NULL,
      PRIMARY KEY(user_id,channel,instance_id)
    );
    CREATE TABLE IF NOT EXISTS pi_channel_bindings (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel TEXT NOT NULL, instance_id TEXT NOT NULL, kind TEXT NOT NULL,
      chat_id TEXT NOT NULL, topic_id TEXT NOT NULL, sender_id TEXT NOT NULL,
      thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      is_owner INTEGER NOT NULL DEFAULT 0, remote_approval_grant TEXT,
      UNIQUE(user_id,channel,instance_id,kind,chat_id,topic_id,sender_id)
    );
    CREATE INDEX IF NOT EXISTS pi_channel_binding_thread ON pi_channel_bindings(thread_id);
    CREATE TABLE IF NOT EXISTS pi_channel_group_threads (
      thread_id TEXT PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
      audience TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pi_channel_deliveries (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      binding_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT, digest TEXT,
      state TEXT NOT NULL DEFAULT 'pending', code TEXT, next_part INTEGER NOT NULL DEFAULT 0,
      receipts TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS pi_channel_delivery_queue ON pi_channel_deliveries(user_id,binding_id)
      WHERE state='pending';
    CREATE INDEX IF NOT EXISTS pi_channel_delivery_run ON pi_channel_deliveries(user_id,run_id);
    CREATE TRIGGER IF NOT EXISTS pi_channel_delivery_revoke AFTER DELETE ON pi_channel_bindings BEGIN
      UPDATE pi_channel_deliveries SET state='failed', code='unbound', payload=NULL
        WHERE user_id=old.user_id AND binding_id=old.id AND state='pending';
    END;
    CREATE TABLE IF NOT EXISTS pi_channel_inbox (
      event_key TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      binding_id TEXT, thread_id TEXT, run_id TEXT, outcome TEXT NOT NULL,
      reply_to TEXT
    );
    CREATE INDEX IF NOT EXISTS pi_channel_run_source ON pi_channel_inbox(run_id, binding_id) WHERE outcome='submitted';
  `);
  // Earlier direct WeCom bindings carried no owner attestation. Never promote them.
  const db = getSqlite();
  if (!db.prepare("SELECT 1 FROM pragma_table_info('pi_channel_bindings') WHERE name='is_owner'").get()) {
    db.exec("ALTER TABLE pi_channel_bindings ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('pi_channel_bindings') WHERE name='remote_approval_grant'").get()) {
    db.exec("ALTER TABLE pi_channel_bindings ADD COLUMN remote_approval_grant TEXT");
  }
  if (!db.prepare("SELECT 1 FROM pragma_table_info('pi_channel_inbox') WHERE name='reply_to'").get()) {
    db.exec("ALTER TABLE pi_channel_inbox ADD COLUMN reply_to TEXT");
  }
}

// The generation never leaves the host. Closing and reopening the switch
// cannot reauthorize a previously displayed decision.
export function remoteApprovalGrant(userId: number, binding: Binding) {
  if (binding.kind !== "direct" || binding.audience !== "owner") return;
  const row = getSqlite().prepare(`SELECT remote_approval_grant AS grantId FROM pi_channel_bindings
    WHERE user_id=? AND id=? AND thread_id=? AND kind='direct' AND (is_owner=1 OR channel='weixin')`)
    .get(userId,binding.id,binding.threadId) as {grantId: string | null} | undefined;
  return row?.grantId ?? undefined;
}

export function setRemoteApproval(userId: number, id: string, enabled: boolean) {
  const result = getSqlite().prepare(`UPDATE pi_channel_bindings
    SET remote_approval_grant=CASE WHEN ? THEN coalesce(remote_approval_grant,?) ELSE NULL END
    WHERE user_id=? AND id=? AND kind='direct' AND (is_owner=1 OR channel='weixin')`)
    .run(Number(enabled),randomUUID(),userId,id);
  if (!result.changes) throw notFound("Verified private channel not found");
  return {enabled};
}

const select = `SELECT id, channel, instance_id AS instanceId, kind, chat_id AS chatId,
    NULLIF(topic_id,'') AS topicId, CASE WHEN kind='group' THEN '' ELSE sender_id END AS senderId,
    thread_id AS threadId, remote_approval_grant IS NOT NULL AS grantEnabled,
    CASE WHEN kind='group' THEN 'group' WHEN channel='weixin' OR is_owner=1 THEN 'owner' ELSE 'guest' END AS audience
  FROM pi_channel_bindings WHERE user_id=?`;

function binding(row: unknown): Binding {
  const { topicId, grantEnabled, ...rest } = row as Omit<Binding, "remoteApproval"> & { grantEnabled: number };
  const remoteApproval = rest.audience === "owner" && grantEnabled === 1;
  return topicId ? { ...rest, topicId, remoteApproval } : { ...rest, remoteApproval };
}

export function listBindings(userId: number) {
  // Pre-existing per-member rows may overlap. Keep the most recently bound
  // thread for each bot, room and topic, without merging their histories.
  return getSqlite().prepare(select + `
    AND (kind='direct' OR rowid IN (
      SELECT MAX(rowid) FROM pi_channel_bindings WHERE user_id=? AND kind='group'
      GROUP BY channel, instance_id, chat_id, topic_id
    ))`).all(userId, userId).map(binding);
}

export function liveBinding(userId: number, id: string) {
  const row = getSqlite().prepare(select + " AND id=?").get(userId,id);
  if (!row) return;
  const current = resolveBinding(userId,binding(row));
  return current?.id === id ? current : undefined;
}

function lookup(userId: number, addr: Address) {
  const row = getSqlite().prepare(select + `
    AND channel=? AND instance_id=? AND kind=? AND chat_id=? AND topic_id=?
    AND (kind='group' OR sender_id=?) ORDER BY rowid DESC LIMIT 1`)
    .get(userId, addr.channel, addr.instanceId, addr.kind, addr.chatId, addr.topicId ?? "", addr.senderId);
  return row ? binding(row) : undefined;
}

function writable(userId: number, threadId: string) {
  const thread = threadRepository.findById(threadId, userId);
  if (thread?.status !== "active" || thread.temporary || thread.knowledgeBaseId) return false;
  if (!thread.workspaceId) return true;
  const workspace = chatWorkspaceRepository.findById(thread.workspaceId, userId);
  return workspace?.status === "active" && !!workspace.rootPath;
}

export function resolveBinding(userId: number, addr: Address) {
  const current = lookup(userId, addr);
  if (current && userRepository.findById(userId)?.isActive && writable(userId, current.threadId)) {
    if (reservation(current.threadId) === audienceKey(userId, current)) {
      return { ...current, senderId: addr.senderId };
    }
  }
}

// An archived conversation no longer admits chat, tools or replies. Its verified
// direct peer can still navigate to a different conversation without a Desktop rebind.
export function ownerNavigation(userId: number, address: Address) {
  if (address.kind !== "direct" || !userRepository.findById(userId)?.isActive) return;
  const current = lookup(userId, address);
  if (current?.audience !== "owner" || reservation(current.threadId) !== undefined) return;
  const thread = threadRepository.findById(current.threadId, userId);
  if (!thread || thread.knowledgeBaseId || thread.status === "deleted") return;
  return current;
}

// A changed binding must invalidate an in-flight tool, including on reopen.
export function channelAccessCurrent(userId: number, threadId: string, access: ChannelAccess) {
  const row = getSqlite().prepare(select + " AND id=? AND thread_id=?").get(userId, access.id, threadId);
  if (!row) return false;
  const current = resolveBinding(userId, binding(row));
  return current?.id === access.id && current.audience === access.audience;
}

// A Desktop reopening a guest/group conversation has no channelAccess, but
// its transcript remains reserved even after the binding has been revoked.
export function privateMemoryAudience(
  userId: number, threadId: string, access?: ChannelAccess,
): MemoryAudience {
  if (access !== undefined) {
    if (!access?.id || !channelAccessCurrent(userId, threadId, access)) return "unknown";
    return access.audience === "owner" ? "owner" : "shared";
  }
  if (!userRepository.findById(userId)?.isActive || !writable(userId, threadId)) return "unknown";
  const db = getSqlite();
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('pi_channel_group_threads','pi_channel_bindings')",
  ).all();
  if (tables.length === 0) return "desktop";
  if (tables.length !== 2) return "unknown";
  return reservation(threadId) !== undefined ? "shared" : "desktop";
}

// Called only on a new authenticated WeCom, Feishu or QQ mention, never on reply checks or replays.
export function openGroupThread(userId: number, addr: Address) {
  if ((addr.channel !== "wecom" && addr.channel !== "feishu" && addr.channel !== "qq") || addr.kind !== "group") return;
  return getSqlite().transaction(() => {
    if (!userRepository.findById(userId)?.isActive) return;
    if (lookup(userId, addr)) return resolveBinding(userId, addr);
    const thread = newChannelThread(userId, addr, false);
    const route = bindThread(userId, { ...addr, threadId: thread.id });
    return { ...route, senderId: addr.senderId };
  }).immediate();
}

// Keep the existing group key stable. Other direct peers also need an exclusive
// transcript, even after unbinding. Only the verified owner's DM can reuse a private thread.
function audienceKey(userId: number, target: Binding) {
  const { channel, instanceId, chatId, topicId, senderId, audience } = target;
  if (audience === "owner") return undefined;
  const key = [userId, channel, instanceId, chatId, topicId ?? ""];
  return JSON.stringify(audience === "group" ? key : [...key, senderId]);
}

function reservation(threadId: string) {
  const row = getSqlite().prepare("SELECT audience FROM pi_channel_group_threads WHERE thread_id=?")
    .get(threadId) as { audience: string } | undefined;
  return row?.audience;
}

function checkAudience(userId: number, target: Binding) {
  const db = getSqlite();
  const { threadId } = target;
  const reserved = reservation(threadId);
  const audience = audienceKey(userId, target);
  if (reserved === audience) return;
  if (reserved !== undefined || !audience) throw badRequest("Thread belongs to another audience");
  if (db.prepare("SELECT 1 FROM pi_channel_bindings WHERE thread_id=? LIMIT 1").get(threadId) ||
      db.prepare("SELECT 1 FROM messages WHERE thread_id=? LIMIT 1").get(threadId) ||
      threadRepository.findById(threadId, userId)?.contextSummary) {
    throw badRequest("Shared and guest bindings require a separate empty thread");
  }
  db.prepare("INSERT INTO pi_channel_group_threads(thread_id,audience) VALUES (?,?)").run(threadId, audience);
}

export function bindThread(userId: number, input: unknown): Binding {
  const parsed = bindingSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Invalid channel binding");
  const { asOwner, ...address } = parsed.data;
  // Only the local authenticated settings handler can confirm a WeCom sender.
  // The Weixin driver has already checked the QR-confirmed peer and bot.
  if (address.kind === "group" && asOwner) throw badRequest("Group is not a private audience");
  if (address.kind === "direct" && address.senderId !== address.chatId) throw badRequest("Invalid direct peer");
  const target: Binding = {
    ...address, id: randomUUID(), remoteApproval: false, senderId: address.kind === "group" ? "" : address.senderId,
    audience: address.kind === "group" ? "group" : address.channel === "weixin" || asOwner ? "owner" : "guest",
  };
  const db = getSqlite();
  return db.transaction(() => {
    if (!writable(userId, target.threadId)) throw notFound("Writable thread not found");
    checkAudience(userId, target);
    const previous = lookup(userId, target);
    if (previous?.threadId === target.threadId && previous.audience === target.audience) return previous;
    // Selecting a new thread keeps this peer's desktop preference. The new
    // binding ID still invalidates all actions from the previous thread.
    target.remoteApproval = previous?.remoteApproval === true && target.audience === "owner";
    if (previous) unbindThread(userId, previous.id);
    db.prepare(`INSERT INTO pi_channel_bindings
      (id,user_id,channel,instance_id,kind,chat_id,topic_id,sender_id,thread_id,is_owner)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(target.id, userId, target.channel, target.instanceId, target.kind,
        target.chatId, target.topicId ?? "", target.senderId, target.threadId, Number(target.audience === "owner"));
    if (target.remoteApproval) setRemoteApproval(userId, target.id, true);
    return target;
  }).immediate();
}

export function unbindThread(userId: number, id: string) {
  const db = getSqlite();
  const row = db.prepare(select + " AND id=?").get(userId, id);
  if (!row) throw notFound("Channel binding not found");
  const route = binding(row);
  if (route.kind === "group") {
    if (lookup(userId, route)?.id !== id) throw notFound("Channel binding not found");
    // Retire the entire route, including any older per-sender entries.
    db.prepare(`DELETE FROM pi_channel_bindings WHERE user_id=? AND channel=? AND instance_id=?
      AND kind='group' AND chat_id=? AND topic_id=?`)
      .run(userId, route.channel, route.instanceId, route.chatId, route.topicId ?? "");
  } else {
    db.prepare("DELETE FROM pi_channel_bindings WHERE user_id=? AND id=?").run(userId, id);
  }
}
