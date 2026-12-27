import type Database from "better-sqlite3";
import type { ConsolidationSettings } from "@ui-chat-mira/core";

export type StoredSettings = ConsolidationSettings & {
  revision: string;
  grant?: {
    epoch: string;
    profileId: string;
    generation: string;
    embedding: string;
  };
};

export type ConsolidationState = {
  enabled: number;
  autoRemember: number;
  access: string;
  learningEpoch: string | null;
  barrier: string;
  // V2 revisions are append-only, including tombstones. New facts can
  // introduce conflicts without rotating the single-statement barrier.
  head: number;
  observations: number;
  settings: StoredSettings;
};

export function readConsolidation(db: Database.Database): ConsolidationState {
  type Row = Omit<ConsolidationState, "settings"> & { consolidation: string | null };
  const { consolidation, ...state } = db.prepare<[], Row>(
    `SELECT enabled,autoRemember,access,learningEpoch,barrier,consolidation,
            (SELECT coalesce(max(rowid),0) FROM revisions) AS head,
            (SELECT coalesce(max(rowid),0) FROM observations) AS observations
     FROM settings`,
  ).get()!;
  const settings: StoredSettings = consolidation === null
    ? { model: null, frequency: { mode: "idle" }, revision: state.access }
    : JSON.parse(consolidation);
  return { ...state, settings };
}

export function changeConsolidation(
  db: Database.Database,
  update: (current: ConsolidationState) => StoredSettings,
) {
  const settings = update(readConsolidation(db));
  db.prepare("UPDATE settings SET consolidation=?").run(JSON.stringify(settings));
}
