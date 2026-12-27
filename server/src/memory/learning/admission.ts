import { verifyScheduleLogin } from "@/db/auth.db";
import { isAppError } from "@/utils/errors";
import { activeConsolidation } from "../consolidation/authority";
import { issuePreferenceGrant, preferenceBinding } from "../preference-candidate";
import { MemoryChangeError } from "../types";

// One exclusive destination per new turn. Keep the existing opaque digest
// for single-turn Pi tasks, including tasks admitted before upgrade.
export type ObservationTicket = {
  epoch: string;
  binding: string;
  session: string;
  timeZone: string;
};

export type LearningTicket = string | ObservationTicket;

type Turn = {
  owner: number;
  learningEpoch: string;
  id: string;
  text: string;
  desktopToken?: string;
  fresh: boolean;
};

export function issueLearningTicket(turn: Turn): LearningTicket | undefined {
  const { owner, id, text, desktopToken } = turn;
  const single = issuePreferenceGrant(turn.learningEpoch, id, text);
  if (!single) return;
  try {
    const login = desktopToken ? verifyScheduleLogin(desktopToken) : undefined;
    const active = activeConsolidation(owner, login);
    if (!active) return single.grant;
    if (!login || !turn.fresh || single.evidence.globalDirective) return;
    const { session, epoch } = active;
    const binding = preferenceBinding(epoch, single.evidence);
    return { epoch, binding, session, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  } catch (error) {
    // Isolation or storage problems must not interrupt a normal reply.
    if (!(error instanceof MemoryChangeError) && !(isAppError(error) && error.statusCode === 403))
      console.warn("Cannot admit preference observation");
  }
}

export function validObservationTicket(owner: number, ticket: ObservationTicket) {
  try {
    const active = activeConsolidation(owner);
    return !!active && active.session === ticket.session && active.epoch === ticket.epoch;
  } catch (error) {
    if (error instanceof MemoryChangeError || (isAppError(error) && error.statusCode === 403)) return false;
    throw error;
  }
}
