import { tokenize } from "@ui-chat-mira/vector";
import { getSqlite } from "@/db";
import type { AgentRunRuntimeInput } from "@/agent/types";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { memoryAllowed, privateMemoryScope } from "../memory-access";
import { obsoleteEvidence } from "../memory-evidence";
import { preferenceParticipants } from "../preference-participants";
import { issuePreferenceGrant } from "../preference-candidate";
import { memoryService } from "../runtime";
import type { MemoryProjectionState } from "../types";

function topics(text: string) {
  return tokenize(
    text
      .toLowerCase()
      .replace(
        /^(?:我(?:个人)?(?:一直|通常|平时|更|比较)?(?:不?喜欢|偏好|习惯|希望以后)|以后|今后|i (?:usually |always )?(?:prefer|like|dislike)|from now on)/iu,
        "",
      ),
  ).filter((t) => t.length > 1 && !/^(使用|优先|希望|每次|the|and|with|to|in|for|of)$/.test(t));
}

// Only the host can issue these bindings. A single-turn grant is spent by
// its Pi task. A registered observation keeps a revocable source binding
// on the original Run after its one-shot marker has been cleared.
type ObservationCheck = { owner: number; epoch: string; view?: MemoryProjectionState; participants?: readonly string[] };
type Answer = {
  userId: number;
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  content: string;
  occurredAt: number | null;
  audience: string;
  roleName: string | null;
};

// Desktop regeneration removes the old assistant row but preserves its
// user parent. Only a previously registered source may rely on the new
// answer. If the original row remains, it must still pass every check.
const registeredAnswer = `CASE
  WHEN EXISTS (SELECT 1 FROM messages WHERE id=r.assistant_message_id) THEN r.id
  ELSE (
    SELECT retry.id FROM agent_runs retry JOIN messages m ON m.id=retry.assistant_message_id
    WHERE retry.thread_id=r.thread_id AND retry.user_id=r.user_id AND retry.assistant_parent_id=u.id
      AND json_type(retry.runtime_input_json,'$.desktopOrigin')='true'
      AND json_type(retry.runtime_input_json,'$.durableCandidate')='true'
      AND retry.runtime_input_json->>'$.memoryScope.audience'='desktop'
      AND retry.runtime_input_json->>'$.memoryScope.access'=r.runtime_input_json->>'$.memoryScope.access'
      AND retry.runtime_input_json->>'$.messages[#-1].content'=u.content
    ORDER BY retry.rowid DESC LIMIT 1
  )
END`;

// Rereads must not materialize the Run's prior conversation, summaries or
// tool payloads. Compare the final submitted statement in SQLite itself.
function answered(runId: string, binding: string, observation?: ObservationCheck) {
  const qualification = observation
    ? `r.user_id=? AND r.observation_binding=? AND t.temporary=0 AND t.knowledge_base_id IS NULL
       AND json_type(r.runtime_input_json,'$.desktopOrigin')='true'
       AND r.runtime_input_json->>'$.channelAccess' IS NULL
       AND json_array_length(u.parts_json)>0
       AND NOT EXISTS (SELECT 1 FROM local_message_answers WHERE run_id IN (r.id, reply.id))`
    : "r.preference_grant=?";
  return getSqlite().prepare<Array<string | number>, Answer>(`
    SELECT r.user_id userId, r.thread_id threadId, u.id userMessageId, r.assistant_message_id assistantMessageId,
           r.runtime_input_json->>'$.roleBinding.name' AS roleName,
           u.content, round(unixepoch(u.created_at, 'subsec') * 1000) AS occurredAt,
           json_extract(r.runtime_input_json, '$.memoryScope', '$.channelAccess') AS audience
    FROM agent_runs r
    JOIN threads t ON t.id=r.thread_id AND t.user_id=r.user_id AND t.status='active'
    JOIN messages u ON u.id=r.assistant_parent_id AND u.thread_id=r.thread_id AND u.role='user'
    JOIN agent_runs reply ON reply.id=${observation?.view ? registeredAnswer : "r.id"} AND reply.status='completed'
    JOIN messages a ON a.id=reply.assistant_message_id AND a.thread_id=r.thread_id AND a.role='assistant'
    WHERE r.id=? AND r.status='completed' AND r.assistant_message_id IS NOT NULL AND ${qualification}
      AND json_type(r.runtime_input_json,'$.durableCandidate')='true'
      AND r.runtime_input_json->>'$.scheduleSource' IS NULL
      AND r.runtime_input_json->>'$.knowledgeBaseId' IS NULL
      AND r.runtime_input_json->>'$.messages[#-1].role'='user'
      AND coalesce(nullif(r.runtime_input_json->>'$.messages[#-1].id',''),u.id)=u.id
      AND r.runtime_input_json->>'$.messages[#-1].content'=u.content
      AND a.metadata->>'$.agent.runId'=reply.id AND a.metadata->>'$.agent.status'='completed'
      AND a.metadata->>'$.lineage.parentId'=u.id AND a.metadata->>'$.agent.runtime'='durable'
      AND NOT EXISTS (SELECT 1 FROM json_each(u.parts_json) p WHERE p.value->>'type' IS NOT 'text')
      AND EXISTS (SELECT 1 FROM json_each(a.parts_json) p WHERE p.value->>'name'='durable-activity'
        AND p.value->>'$.value.kind'='run_outcome' AND p.value->>'$.value.status'='answered'
        AND p.value->>'$.value.id'='outcome:'||reply.id)
      AND NOT EXISTS (SELECT 1 FROM json_each(a.parts_json) p WHERE p.value->>'$.value.kind'='tool'
        AND (p.value->>'$.value.toolId'='memory' OR p.value->>'$.value.status' IS NOT 'completed'))
  `).get(...(observation ? [runId, observation.owner, binding] : [runId, binding]));
}

function original(runId: string, binding: string, observation?: ObservationCheck) {
  const row = answered(runId, binding, observation);
  if (!row) return;
  const { userId, threadId, userMessageId, assistantMessageId } = row;
  const [scope, channel] = JSON.parse(row.audience) as [
    AgentRunRuntimeInput["memoryScope"], AgentRunRuntimeInput["channelAccess"] | null,
  ];
  const channelAccess = channel ?? undefined;
  if (
    !privateMemoryScope(scope) || scope.userId !== userId || !scope.access ||
    (observation && scope.audience !== "desktop") ||
    scope.audience !== privateMemoryAudience(userId, threadId, channelAccess)
  ) return;

  // A batch view comes from the version store query that already excludes
  // processed sources. Admission and single-turn learning check the ledger here.
  if (!observation?.view &&
      (!memoryService.hasVersionedStore(userId) ||
       memoryService.processedTurns(userId, threadId, channelAccess).has(userMessageId))) return;
  const view = observation?.view ?? memoryService.projectionState(userId);
  const epoch = observation ? observation.epoch : view.learningEpoch;
  if (!epoch || !memoryAllowed(scope, "learn", view)) return;
  const participants = observation?.participants ?? preferenceParticipants(userId);
  const candidate = issuePreferenceGrant(epoch, userMessageId, row.content,
    row.roleName ? [...participants, row.roleName] : participants);
  if (!candidate || candidate.grant !== binding) return;
  const { text, evidence } = candidate;

  // A related current preference is a comparison candidate. Both paths
  // still exclude withdrawn preferences and explicit corrections.
  const keys = new Set(topics(text));
  const blocked = observation ? view.excluded : [...view.current, ...view.excluded];
  if (!keys.size || blocked.some(
    r => (r.kind === "preference" || r.kind === "constraint" || r.content.trim() === text ||
          (r.content.length >= 4 && text.includes(r.content))) &&
         topics(r.content).some(k => keys.has(k)),
  )) return;
  if (observation) {
    const message = { id: userMessageId, role: "user", content: row.content };
    if (obsoleteEvidence(threadId, view.excluded, [message]).omit(message)) return;
  }
  return {
    userId, text, evidence, occurredAt: row.occurredAt,
    source: { type: "conversation" as const, threadId, userMessageId, assistantMessageId },
    grant: { scope, channelAccess, action: "learn" as const },
  };
}

export function readSinglePreference(runId: string, ticket: string) {
  const row = original(runId, ticket);
  if (!row) return;
  const { userId, text, source, grant } = row;
  return { userId, text, source, grant };
}

// Caller verifies the current consolidation epoch. A supplied batch view
// must cover the same owner and be paired with the unprocessed-source query.
export function readObservation(
  runId: string, epoch: string, binding: string, owner: number, view?: MemoryProjectionState,
  participants?: readonly string[],
) {
  const row = original(runId, binding, { owner, epoch, view, participants });
  if (!row || row.occurredAt === null) return;
  const { userId, text, occurredAt, source, evidence } = row;
  const { threadId, userMessageId, assistantMessageId } = source;
  const { revision, fragment } = evidence;
  return { userId, threadId, userMessageId, assistantMessageId, text, revision, fragment, occurredAt };
}

// Count only revalidated references. Message IDs are global primary keys.
// A retry, another persona or a replay after midnight adds no support.
type SourceTime = { threadId: string; userMessageId: string; occurredAt: number; timeZone: string };

export function evidenceSupport(rows: readonly SourceTime[]) {
  const messages = new Set<string>();
  const conversations = new Set<string>();
  const days = new Set<string>();
  const calendars = new Map<string, Intl.DateTimeFormat>();
  for (const { threadId, userMessageId, occurredAt, timeZone } of rows) {
    if (messages.has(userMessageId)) continue;
    messages.add(userMessageId);
    conversations.add(threadId);
    let calendar = calendars.get(timeZone);
    if (!calendar) {
      calendar = new Intl.DateTimeFormat("en-CA", { timeZone });
      calendars.set(timeZone, calendar);
    }
    days.add(calendar.format(occurredAt));
  }
  return { messages: messages.size, days: days.size, conversations: conversations.size };
}
