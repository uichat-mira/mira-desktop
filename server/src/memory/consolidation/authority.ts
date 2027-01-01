import { randomUUID } from "node:crypto";
import type {
  ConsolidationChange, ConsolidationTargets, ConsolidationView,
} from "@ui-chat-mira/core";
import { sha256Hex } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import type { verifyScheduleLogin } from "@/db/auth.db";
import { isAppError } from "@/utils/errors";
import { currentScheduleSession } from "@/schedules/session";
import { memoryService } from "../runtime";
import { MemoryChangeError } from "../types";
import type { ConsolidationState, StoredSettings } from "./storage";
import { consolidationTargets } from "./destinations";

type Login = NonNullable<ReturnType<typeof verifyScheduleLogin>>;
const fingerprint = (...parts: unknown[]) => sha256Hex(JSON.stringify(parts));

// Changing a fact invalidates a pending comparison, not the user's consent
// or a settings edit. Only the batch proof includes the write barrier and revision head.
function revision(state: ConsolidationState, profileId: string) {
  return fingerprint(profileId, state.access, state.learningEpoch, state.settings.revision);
}

function status(state: ConsolidationState, profileId: string, targets: ConsolidationTargets): ConsolidationView["status"] {
  if (!state.enabled) return "memory-off";
  if (!state.autoRemember) return "learning-off";
  const { grant } = state.settings;
  if (!grant) return "off";
  if (!targets.generation) return "generation-unavailable";
  if (!targets.embedding) return "embedding-unavailable";
  if (grant.profileId !== profileId || grant.generation !== targets.generation.revision ||
      grant.embedding !== targets.embedding.revision) return "authorization-required";
  return "ready";
}

export function consolidationView(login: Login): ConsolidationView {
  const state = memoryService.consolidationState(login.owner);
  const { model, frequency, grant } = state.settings;
  const targets = consolidationTargets(login.owner, model);
  return {
    model, frequency, ...targets, revision: revision(state, login.profileId),
    enabled: !!grant, status: status(state, login.profileId, targets),
  };
}

function nextSettings(login: Login, state: ConsolidationState, change: ConsolidationChange): StoredSettings {
  const { owner, profileId } = login;
  if (revision(state, profileId) !== change.revision) throw new MemoryChangeError("conflict");
  const previous = state.settings;
  if (!change.enabled)
    return { revision: randomUUID(), model: previous.model, frequency: previous.frequency };

  // A valid local token can revoke. A new grant also requires the live
  // desktop login, checked inside the serialized settings transaction.
  currentScheduleSession(getSqlite(), owner, login);
  if (!state.enabled || !state.autoRemember) throw new MemoryChangeError("conflict");
  const { model, frequency, consent } = change;
  const { generation, embedding } = consolidationTargets(owner, model);
  if (!generation || !embedding || consent.generationRevision !== generation.revision ||
      consent.cloudEmbeddingRevision !== (embedding.provider === "builtin" ? undefined : embedding.revision))
    throw new MemoryChangeError("conflict");

  const unchanged = status(state, profileId, { generation, embedding }) === "ready" &&
    (previous.model === null) === (model === null);
  return {
    revision: randomUUID(), model, frequency,
    grant: unchanged ? previous.grant : {
      epoch: randomUUID(), profileId, generation: generation.revision, embedding: embedding.revision,
    },
  };
}

export async function saveConsolidation(login: Login, change: ConsolidationChange) {
  await memoryService.updateConsolidation(login.owner, state => nextSettings(login, state, change));
  return consolidationView(login);
}

export type ConsolidationBatch = {
  owner: number;
  epoch: string;
  revision: string;
  proof: string;
};

// No grant means single-turn mode. An existing but suspended grant must
// fail closed instead of silently selecting another model.
export function activeConsolidation(owner: number, reader?: Login) {
  const state = memoryService.consolidationState(owner);
  const { grant, model } = state.settings;
  if (!grant) return;
  const db = getSqlite();
  const session = currentScheduleSession(db, owner, reader);
  const targets = consolidationTargets(owner, model);
  if (status(state, grant.profileId, targets) !== "ready" ||
      !db.prepare("SELECT 1 FROM browser_profile_identities WHERE user_id=? AND profile_id=?").get(owner, grant.profileId))
    throw new MemoryChangeError("unavailable");
  return { state, epoch: grant.epoch, session };
}

// Host only. At each admission, send and commit compare against the ORIGINAL
// proof. Reopening a Pi store or knowing a batch ID supplies no authority.
export function authorizeConsolidation(owner: number, expected?: ConsolidationBatch) {
  const active = activeConsolidation(owner);
  if (!active) throw new MemoryChangeError("unavailable");
  const { state, session, epoch } = active;
  const { revision } = state.settings;
  const proof = fingerprint(owner, session, epoch, revision, state.access, state.learningEpoch, state.barrier, state.head, state.observations);
  if (expected && (expected.owner !== owner || expected.epoch !== epoch ||
      expected.revision !== revision || expected.proof !== proof))
    throw new MemoryChangeError("conflict");
  return { owner, epoch, revision, proof } satisfies ConsolidationBatch;
}

// Pi treats revocation as cancellation, but a storage failure as a fault.
export function currentConsolidationBatch(batch: ConsolidationBatch) {
  try {
    authorizeConsolidation(batch.owner, batch);
    return true;
  } catch (error) {
    if (error instanceof MemoryChangeError || (isAppError(error) && error.statusCode === 403)) return false;
    throw error;
  }
}
