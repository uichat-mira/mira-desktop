import { randomUUID } from "node:crypto";
import { getSqlite } from "@/db";
import { decryptSecret, encryptSecret } from "@/utils/crypto.js";
import { badRequest, createRouteError, forbidden } from "@/utils/route-errors.js";
import { resolveBinding } from "../pi-channel/bindings.js";

export interface Identity {
  bot: string;
  peer: string;
  origin: string;
  generation: string;
  expired: number;
}

export function initializeWeixin() {
  const db = getSqlite();
  db.transaction(() => {
    // A bot has one polling owner. Upgrade the old one-login-per-user table
    // in place without decrypting secrets or changing existing binding IDs.
    const legacy = db.prepare("SELECT 1 FROM pragma_table_info('pi_channel_weixin') WHERE name='user_id' AND pk=1").get();
    if (legacy) db.exec("ALTER TABLE pi_channel_weixin RENAME TO pi_channel_weixin_legacy");
    db.exec(`
      CREATE TABLE IF NOT EXISTS pi_channel_weixin (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        bot TEXT NOT NULL PRIMARY KEY, peer TEXT NOT NULL, origin TEXT NOT NULL,
        generation TEXT NOT NULL, credential TEXT, context TEXT, cursor TEXT
      );
      CREATE INDEX IF NOT EXISTS pi_channel_weixin_owner ON pi_channel_weixin(user_id);
    `);
    if (legacy) db.exec(`
      INSERT INTO pi_channel_weixin (user_id, bot, peer, origin, generation, credential, context, cursor)
        SELECT user_id, bot, peer, origin, generation, credential, context, cursor FROM pi_channel_weixin_legacy;
      DROP TABLE pi_channel_weixin_legacy;
    `);
  }).immediate();
}

const select = `SELECT bot, peer, origin, generation, credential IS NULL AS expired
  FROM pi_channel_weixin WHERE user_id=?`;

export function identities(owner: number) {
  return getSqlite().prepare(select + " ORDER BY bot").all(owner) as Identity[];
}

export function identity(owner: number, bot: string) {
  return getSqlite().prepare(select + " AND bot=?").get(owner, bot) as Identity | undefined;
}

export function address(id: Pick<Identity, "bot" | "peer">) {
  return { channel: "weixin", instanceId: id.bot, kind: "direct", chatId: id.peer, senderId: id.peer } as const;
}

export function binding(owner: number, id: Identity) {
  return resolveBinding(owner, address(id));
}

function remove(owner: number, bot: string) {
  const db = getSqlite();
  db.prepare("DELETE FROM pi_channel_bindings WHERE user_id=? AND channel='weixin' AND instance_id=?")
    .run(owner, bot);
  db.prepare("DELETE FROM pi_channel_weixin WHERE user_id=? AND bot=?").run(owner, bot);
  db.prepare("DELETE FROM pi_channel_defaults WHERE user_id=? AND channel='weixin' AND instance_id=?").run(owner, bot);
}

export function unlink(owner: number, bot: string) {
  getSqlite().transaction(() => remove(owner, bot)).immediate();
}

export function saveLogin(owner: number, bot: string, peer: string, origin: string, token: string, replace?: Identity) {
  const db = getSqlite();
  db.transaction(() => {
    if (replace && identity(owner, replace.bot)?.generation !== replace.generation) {
      throw badRequest("Weixin login changed during scan");
    }
    const existing = db.prepare("SELECT user_id FROM pi_channel_weixin WHERE bot=?").get(bot) as { user_id: number } | undefined;
    if (existing && existing.user_id !== owner) throw forbidden("This ClawBot belongs to another account");
    if (existing && replace?.bot !== bot) {
      throw createRouteError({ statusCode: 409, code: "WEIXIN_ALREADY_BOUND", message: "This ClawBot is already connected" });
    }
    if (replace) remove(owner, replace.bot);
    db.prepare(`INSERT INTO pi_channel_weixin (user_id, bot, peer, origin, generation, credential)
      VALUES (?,?,?,?,?,?)`).run(owner, bot, peer, origin, randomUUID(), encryptSecret(token));
  }).immediate();
}

export function expire(owner: number, id: Identity) {
  getSqlite().prepare(`UPDATE pi_channel_weixin SET credential=NULL, context=NULL, cursor=NULL
    WHERE user_id=? AND bot=? AND generation=?`).run(owner, id.bot, id.generation);
}

function column(key: string) {
  if (key !== "context" && key !== "cursor" && key !== "credential") throw Error("Invalid Weixin state");
  return key;
}

export function hasContext(owner: number, id: Identity) {
  return !!getSqlite().prepare(`SELECT 1 FROM pi_channel_weixin WHERE user_id=? AND bot=? AND generation=?
    AND credential IS NOT NULL AND context IS NOT NULL`).get(owner,id.bot,id.generation);
}

export function read(owner: number, id: Identity, key: string) {
  const row = getSqlite().prepare(`SELECT ${column(key)} AS value FROM pi_channel_weixin
    WHERE user_id=? AND bot=? AND generation=? AND credential IS NOT NULL`).get(owner, id.bot, id.generation) as { value: string | null } | undefined;
  if (!row) throw Error("Weixin login changed");
  return decryptSecret(row.value) || undefined;
}

export function write(owner: number, id: Identity, key: string, value: string | null) {
  if (key === "credential") throw Error("Credential is not adapter state");
  const result = getSqlite().prepare(`UPDATE pi_channel_weixin SET ${column(key)}=?
    WHERE user_id=? AND bot=? AND generation=? AND credential IS NOT NULL`).run(encryptSecret(value), owner, id.bot, id.generation);
  if (!result.changes) throw Error("Weixin login changed");
}
