import { and, asc, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import { getDb, getSqlite } from "@/db";
import {
  messages,
  threads,
  type Message,
  type NewMessage,
  type NewThread,
  type Thread,
} from "@/db/schema";
import { nowIso } from "@/utils/time.js";

export interface ThreadListFilters {
  userId: number;
  status?: "active" | "archived";
  sortBy?: "createdAt" | "updatedAt";
  sortOrder?: "asc" | "desc";
}

export interface ThreadWithMessageCount extends Thread {
  messageCount: number;
  lastMessageContent: string | null;
}

// Resolve the newest row before reading its body so the sort only sees keys.
const selectThreadWithStats = {
  ...getTableColumns(threads),
  messageCount: sql<number>`(
    SELECT COUNT(*) FROM messages WHERE thread_id = threads.id
  )`.as("message_count"),
  lastMessageContent: sql<string | null>`(
    SELECT content FROM messages WHERE rowid = (
      SELECT rowid FROM messages WHERE thread_id = threads.id
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    )
  )`.as("last_message_content"),
};

const selectMessageColumns = {
  id: messages.id,
  threadId: messages.threadId,
  role: messages.role,
  content: messages.content,
  partsJson: messages.partsJson,
  metadata: messages.metadata,
  createdAt: messages.createdAt,
};

export const threadRepository = {
  list(filters: ThreadListFilters): Thread[] {
    const db = getDb();
    const conditions: any[] = [];

    conditions.push(eq(threads.userId, filters.userId), eq(threads.temporary, false));

    if (filters.status) {
      conditions.push(eq(threads.status, filters.status));
    } else {
      conditions.push(eq(threads.status, "active"));
    }

    const orderColumn =
      filters.sortBy === "createdAt" ? threads.createdAt : threads.updatedAt;

    return db
      .select()
      .from(threads)
      .where(and(...conditions))
      .orderBy(
        filters.sortOrder === "asc" ? asc(orderColumn) : desc(orderColumn),
      )
      .all();
  },

  // 优化版本：使用子查询一次性获取线程列表及其消息统计
  listWithMessageStats(filters: ThreadListFilters): ThreadWithMessageCount[] {
    const db = getDb();
    const conditions: any[] = [];

    conditions.push(eq(threads.userId, filters.userId), eq(threads.temporary, false));

    if (filters.status) {
      conditions.push(eq(threads.status, filters.status));
    } else {
      conditions.push(eq(threads.status, "active"));
    }

    const orderColumn =
      filters.sortBy === "createdAt" ? threads.createdAt : threads.updatedAt;

    return db
      .select(selectThreadWithStats)
      .from(threads)
      .where(and(...conditions))
      .orderBy(
        filters.sortOrder === "asc" ? asc(orderColumn) : desc(orderColumn),
      )
      .all();
  },

  findById(id: string, userId?: number): Thread | undefined {
    const db = getDb();

    const conditions: any[] = [eq(threads.id, id)];

    if (userId !== undefined) {
      conditions.push(eq(threads.userId, userId));
    }

    return db
      .select()
      .from(threads)
      .where(and(...conditions))
      .limit(1)
      .get();
  },

  findByIdWithMessages(
    id: string,
    userId?: number,
  ): { thread: Thread; messages: Message[] } | null {
    const thread = this.findById(id, userId);
    if (!thread) {
      return null;
    }

    const db = getDb();
    const messagesResult = db
      .select()
      .from(messages)
      .where(eq(messages.threadId, id))
      .orderBy(asc(messages.createdAt), sql`rowid asc`)
      .all();

    return { thread, messages: messagesResult };
  },

  findHistoryPage(
    id: string,
    userId: number,
    limit: number,
    beforeMessageId?: string,
  ) {
    return getDb().transaction((tx) => {
      const thread = tx
        .select(selectThreadWithStats)
        .from(threads)
        .where(and(eq(threads.id, id), eq(threads.userId, userId)))
        .get();
      if (!thread) return null;

      const belongsToThread = eq(messages.threadId, id);
      const cursor = beforeMessageId === undefined
        ? undefined
        : tx
            .select({ createdAt: messages.createdAt, rowId: sql<number>`rowid` })
            .from(messages)
            .where(and(belongsToThread, eq(messages.id, beforeMessageId)))
            .get();
      if (beforeMessageId !== undefined && !cursor) return null;

      // Read one extra key for lineage, never its parts or metadata.
      const keys = tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(
          belongsToThread,
          cursor
            ? sql`(${messages.createdAt}, rowid) < (${cursor.createdAt}, ${cursor.rowId})`
            : undefined,
        ))
        .orderBy(desc(messages.createdAt), sql`rowid desc`)
        .limit(limit + 1)
        .all();
      const previousMessageId = keys[limit]?.id ?? null;
      const pageIds = keys.slice(0, limit).map((key) => key.id);
      const page = tx
        .select(selectMessageColumns)
        .from(messages)
        .where(inArray(messages.id, pageIds))
        .orderBy(asc(messages.createdAt), sql`rowid asc`)
        .all();
      return { thread, messages: page, previousMessageId };
    });
  },

  create(data: Omit<NewThread, "id" | "createdAt" | "updatedAt">): Thread {
    const db = getDb();
    const now = nowIso();
    return db
      .insert(threads)
      .values({
        ...data,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .get();
  },

  updateById(
    id: string,
    data: Partial<Omit<NewThread, "id" | "createdAt">>,
  ): Thread | undefined {
    const db = getDb();
    return db
      .update(threads)
      .set({
        ...data,
        updatedAt: nowIso(),
      })
      .where(eq(threads.id, id))
      .returning()
      .get();
  },

  deleteById(id: string): boolean {
    const db = getDb();
    const result = db.delete(threads).where(eq(threads.id, id)).run();
    return result.changes > 0;
  },

  softDeleteById(id: string): Thread | undefined {
    return this.updateById(id, { status: "deleted" });
  },

  archiveById(id: string): Thread | undefined {
    return this.updateById(id, { status: "archived" });
  },

  restoreById(id: string): Thread | undefined {
    return this.updateById(id, { status: "active" });
  },
};

export const messageRepository = {
  saveLocalAnswer(owner: { userId: number; threadId: string; runId: string }, text: string) {
    // The Host already created the assistant message before starting Pi.
    // Never create a detached answer or attach it to a replacement message.
    const result = getSqlite().prepare(`
      INSERT INTO local_message_answers (message_id, run_id, answer)
      SELECT m.id, r.id, ? FROM agent_runs r
      JOIN messages m ON m.id = r.assistant_message_id AND m.thread_id = r.thread_id
      JOIN threads t ON t.id = m.thread_id AND t.user_id = r.user_id
      WHERE r.id = ? AND r.user_id = ? AND r.thread_id = ? AND r.status = 'running'
        AND m.role = 'assistant' AND json_extract(m.metadata, '$.agent.runId') = r.id
    `).run(text, owner.runId, owner.userId, owner.threadId);
    if (result.changes !== 1) throw Error("Original local message is unavailable");
  },

  // Reading saved history belongs to the local account, independently of
  // whether its old model, connector, approval or login session is still live.
  findLocalAnswer(userId: number, runId: string) {
    return getSqlite().prepare(`
      SELECT a.answer AS text, m.thread_id AS threadId, m.id AS messageId
      FROM local_message_answers a JOIN messages m ON m.id = a.message_id
      JOIN threads t ON t.id = m.thread_id
      WHERE a.run_id = ? AND t.user_id = ? AND t.status <> 'deleted'
        AND m.role = 'assistant' AND json_extract(m.metadata, '$.agent.runId') = a.run_id
        AND json_extract(m.metadata, '$.agent.status') = 'completed'
    `).get(runId, userId) as { text: string; threadId: string; messageId: string } | undefined;
  },

  listByThread(threadId: string): Message[] {
    const db = getDb();
    return db
      .select(selectMessageColumns)
      .from(messages)
      .where(eq(messages.threadId, threadId))
      .orderBy(asc(messages.createdAt), sql`rowid asc`)
      .all();
  },

  findById(id: string): Message | undefined {
    const db = getDb();
    return db
      .select(selectMessageColumns)
      .from(messages)
      .where(eq(messages.id, id))
      .limit(1)
      .get();
  },

  create(data: Omit<NewMessage, "id" | "createdAt">): Message {
    const db = getDb();
    return db
      .insert(messages)
      .values({
        ...data,
        createdAt: nowIso(),
      })
      .returning(selectMessageColumns)
      .get();
  },

  createBatch(
    threadId: string,
    items: Array<Omit<NewMessage, "id" | "threadId" | "createdAt">>,
  ): Message[] {
    const db = getDb();
    const now = nowIso();
    return db
      .insert(messages)
      .values(
        items.map((item) => ({
          ...item,
          threadId,
          createdAt: now,
        })),
      )
      .returning(selectMessageColumns)
      .all();
  },

  updateById(
    id: string,
    data: Partial<Omit<NewMessage, "id" | "threadId" | "createdAt">>,
  ): Message | undefined {
    const db = getDb();
    return db
      .update(messages)
      .set(data)
      .where(eq(messages.id, id))
      .returning(selectMessageColumns)
      .get();
  },

  deleteById(id: string): boolean {
    const db = getDb();
    const result = db.delete(messages).where(eq(messages.id, id)).run();
    return result.changes > 0;
  },

  deleteByThread(threadId: string): number {
    const db = getDb();
    const result = db
      .delete(messages)
      .where(eq(messages.threadId, threadId))
      .run();
    return result.changes;
  },
};
