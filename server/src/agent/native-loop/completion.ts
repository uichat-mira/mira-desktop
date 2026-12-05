import { getEvidencePayload } from "../evidence";
import { validateAndFreezeFinalizationPacket } from "../finalization";
import type { AgentNodeState } from "../node-runtime";
import type { AgentEvidenceReference, AgentFinalizationPacket, AgentObservation } from "../types";

export const COMPLETE_TASK = "mira_complete_task";
export const REQUEST_INPUT = "mira_request_input";

// Candidate-only terminal protocol. This is not a progress/report tool and
// does not invoke a second model to judge or summarize the run.
export const completionCriteria = (state: AgentNodeState) =>
  [...new Set(state.currentTaskFrame?.completionCriteria ?? state.goal.successCriteria)];

export const completionSchema = (state: AgentNodeState) => ({
  type: "object",
  properties: {
    reason: { type: "string", minLength: 1 },
    completionProof: {
      type: "array", minItems: 1,
      items: {
        type: "object", properties: {
          criterion: { type: "string", enum: completionCriteria(state) },
          evidenceRefs: { type: "array", items: { type: "string", pattern: "^(tool|retrieval|observation):[0-9]+$" } },
        }, required: ["criterion", "evidenceRefs"], additionalProperties: false,
      },
    },
    unresolvedGaps: { type: "array", items: { type: "string" } },
  }, required: ["reason", "completionProof", "unresolvedGaps"], additionalProperties: false,
});

// An existing Child can report completed without doing any work. For an
// evidence-backed Main task require the runtime's successful execution trace,
// not just the Child's model-authored summary or an administrative observation.
export const isSuccessfulChildObservation = (item: AgentObservation | undefined): boolean => {
  if (!item?.stepId.startsWith("subagent:") || item.status !== "ok" || item.summary?.status !== "completed" || item.summary.gaps?.length || item.summary.error) return false;
  const data = item.summary.data;
  if (data?.kind !== "generic_structured" || !data.preview || typeof data.preview !== "object") return false;
  const preview = data.preview as {status?:unknown;trace?:{events?:Array<{type?:unknown;details?:{bindingExecuted?:unknown;evidenceAdded?:unknown;artifactCount?:number}}>}};
  return preview.status === "completed" && Array.isArray(preview.trace?.events) && preview.trace.events.some(e => e.type === "tool.completed" && e.details?.bindingExecuted === true && (e.details.evidenceAdded === true || (e.details.artifactCount ?? 0) > 0));
};

/** Reuse the canonical packet validator, with the stricter candidate rule
 * that only successful, committed execution evidence can support completion.
 * This validates structural coverage and evidence provenance, not whether a
 * model's semantic interpretation of a successful result is correct. */
export const proposeCompletion = (state: AgentNodeState, args: unknown, basis: "evidence" | "conversation") => {
  const reject = (error: string) => ({ ok: false, error } as const);
  if (state.pendingApproval || state.pendingToolCall || state.errorMessage || state.pendingEvidenceObservation || state.pendingToolExecution || state.pendingRetrievalEvidence) return reject("Resolve the pending governed boundary before completion.");
  if (!args || typeof args !== "object" || Array.isArray(args)) return reject("Malformed completion proposal.");
  const { reason, completionProof, unresolvedGaps } = args as Record<string, unknown>;
  if (typeof reason !== "string" || !Array.isArray(completionProof) || !Array.isArray(unresolvedGaps) || !unresolvedGaps.every(x => typeof x === "string")) return reject("Malformed completion proposal.");
  const criteria = completionCriteria(state);
  if (criteria.length === 0 || completionProof.length !== criteria.length) return reject("Provide exactly one proof for each current completion criterion.");
  const seen = new Set<string>();
  const evidence = getEvidencePayload(state);
  const needsEvidence = basis === "evidence" || evidence.toolExecutions.length > 0 || evidence.retrievals.length > 0 || evidence.observations.some(o => o.stepId.startsWith("subagent:"));
  const successfulRef = (ref: string) => {
    const match = /^(tool|retrieval|observation):(0|[1-9][0-9]*)$/.exec(ref);
    if (!match) return false;
    const index = Number(match[2]);
    const goodSummary = (s: {status: string; gaps?: string[]; error?: string} | undefined) => !s || (s.status === "completed" && !s.gaps?.length && !s.error);
    if (match[1] === "tool") {
      const item = evidence.toolExecutions[index];
      return item?.status === "completed" && goodSummary(item.summary);
    }
    if (match[1] === "retrieval") {
      const item = evidence.retrievals[index];
      return Boolean(item && item.chunkCount > 0 && item.chunks.length > 0 && goodSummary(item.summary));
    }
    const item = evidence.observations[index];
    return isSuccessfulChildObservation(item);
  };
  const proof: AgentFinalizationPacket["completionProof"] = [];
  for (const item of completionProof) {
    if (!item || typeof item !== "object" || typeof item.criterion !== "string" || !criteria.includes(item.criterion) || seen.has(item.criterion) || !Array.isArray(item.evidenceRefs) || !item.evidenceRefs.every((r: unknown) => typeof r === "string")) return reject("Invalid, duplicate or unknown completion criterion.");
    seen.add(item.criterion);
    const refs: string[] = item.evidenceRefs;
    if ((needsEvidence && !refs.length) || !refs.every(successfulRef)) return reject("Each execution criterion needs successful committed evidence; missing, failed, partial or administrative observations cannot prove completion.");
    proof.push({ criterion: item.criterion, evidenceRefs: refs as AgentEvidenceReference[] });
  }
  const result = validateAndFreezeFinalizationPacket({ action: {type: "answer", reason, completionProof: proof, unresolvedGaps}, evidence });
  return result.packet ? {ok: true as const, packet:result.packet} : reject(result.error ?? "Completion rejected.");
};
