import { getSqlite } from "@/db";
import { readRoleAvatar } from "./repositories/role-installations";

export function initializeRoleAvatars() {
  getSqlite().exec(`
    CREATE TABLE IF NOT EXISTS role_history_avatars (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      avatar_id TEXT NOT NULL,
      image BLOB NOT NULL,
      PRIMARY KEY(user_id, avatar_id)
    );
    CREATE TABLE IF NOT EXISTS role_avatar_messages (
      message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      avatar_id TEXT NOT NULL,
      FOREIGN KEY(user_id, avatar_id) REFERENCES role_history_avatars(user_id, avatar_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_role_avatar_messages ON role_avatar_messages(user_id, avatar_id);
    CREATE TRIGGER IF NOT EXISTS release_role_avatar AFTER DELETE ON role_avatar_messages
      WHEN NOT EXISTS (SELECT 1 FROM role_avatar_messages WHERE user_id=OLD.user_id AND avatar_id=OLD.avatar_id)
      BEGIN
        DELETE FROM role_history_avatars WHERE user_id=OLD.user_id AND avatar_id=OLD.avatar_id;
      END;
  `);
}

type Message = { id: string; role: string; metadata: Record<string, unknown> };

function packageAvatar(message?: Message) {
  if (message?.role !== "assistant") return;
  const agent = message.metadata.agent as { persona?: { roleId: string; revisionId: string; avatarId?: string } };
  const persona = agent?.persona;
  return typeof persona?.avatarId === "string" && /^package:[0-9a-f]{64}$/.test(persona.avatarId)
    ? persona : undefined;
}

// Called inside the canonical message transaction. Keep one sanitized image per
// owner and digest, never the package, grant or original private answer.
export function syncRoleAvatar(userId: number, message: Message, previous?: Message) {
  const old = packageAvatar(previous);
  const next = packageAvatar(message);
  if (old?.avatarId === next?.avatarId) return;
  const db = getSqlite();
  if (old) db.prepare("DELETE FROM role_avatar_messages WHERE message_id=?").run(message.id);
  if (!next) return;
  const image = readRoleAvatar(userId, next.roleId, next.revisionId);
  if (!image) return;
  db.prepare("INSERT OR IGNORE INTO role_history_avatars VALUES (?,?,?)").run(userId, next.avatarId, image);
  db.prepare("INSERT INTO role_avatar_messages VALUES (?,?,?)").run(message.id, userId, next.avatarId);
}

export function getPersonaAvatar(userId: number, sha256: string) {
  const id = "package:" + sha256;
  const row = getSqlite().prepare<[number, string, number, string], { image: Buffer }>(`
    SELECT image FROM role_history_avatars WHERE user_id=? AND avatar_id=?
    UNION ALL
    SELECT a.avatar FROM role_install_assets a JOIN role_revisions v ON a.revision_id=v.revision_id
      JOIN roles r ON r.id=v.role_id
      WHERE r.user_id=? AND v.content_json->>'$.avatarId'=? AND a.avatar IS NOT NULL
    LIMIT 1
  `).get(userId, id, userId, id);
  if (!row) return;
  return {
    mediaType: row.image[0] === 0x89 ? "image/png" : "image/webp",
    base64: row.image.toString("base64"),
  };
}
