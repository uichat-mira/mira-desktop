import type Database from "better-sqlite3";

// Identifiers are global within the host message store. Never copy the
// statement, an answer, or a replayable model prompt into the memory store.
export const observationSchema = `
  CREATE TABLE observations (
    userMessageId TEXT PRIMARY KEY, threadId TEXT NOT NULL,
    assistantMessageId TEXT NOT NULL, runId TEXT UNIQUE NOT NULL,
    epoch TEXT NOT NULL, binding TEXT NOT NULL, revision TEXT NOT NULL,
    start INTEGER NOT NULL, end INTEGER NOT NULL,
    occurredAt INTEGER NOT NULL, timeZone TEXT NOT NULL
  );
  CREATE TRIGGER withdraw_observations AFTER UPDATE OF consolidation ON settings
  WHEN OLD.consolidation->>'$.grant.epoch' IS NOT NEW.consolidation->>'$.grant.epoch'
  BEGIN
    DELETE FROM observations;
  END;
`;

export type Observation = {
  userMessageId: string;
  threadId: string;
  assistantMessageId: string;
  runId: string;
  epoch: string;
  binding: string;
  revision: string;
  start: number;
  end: number;
  occurredAt: number;
  timeZone: string;
};

export function observe(db: Database.Database, row: Observation) {
  db.prepare(`INSERT INTO observations
    (userMessageId,threadId,assistantMessageId,runId,epoch,binding,revision,start,end,occurredAt,timeZone)
    SELECT @userMessageId,@threadId,@assistantMessageId,@runId,@epoch,@binding,@revision,
           @start,@end,@occurredAt,@timeZone
    FROM settings WHERE enabled AND autoRemember AND consolidation->>'$.grant.epoch'=@epoch
      AND NOT EXISTS (SELECT 1 FROM processed WHERE threadId=@threadId AND userMessageId=@userMessageId)
    ON CONFLICT(userMessageId) DO NOTHING`).run(row);
}

export function observations(db: Database.Database, epoch: string, ids?: string[]) {
  const subset = ids ? "AND o.userMessageId IN (SELECT value FROM json_each(?))" : "";
  return db.prepare<string[], Observation>(`
    SELECT o.* FROM observations o JOIN settings s ON s.consolidation->>'$.grant.epoch'=o.epoch
    WHERE s.enabled AND s.autoRemember AND o.epoch=? ${subset}
      AND NOT EXISTS (SELECT 1 FROM processed p WHERE p.threadId=o.threadId AND p.userMessageId=o.userMessageId)
    ORDER BY o.occurredAt,o.userMessageId`).all(...(ids ? [epoch, JSON.stringify(ids)] : [epoch]));
}
