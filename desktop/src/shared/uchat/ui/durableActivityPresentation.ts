import { isPublicActivity, type PublicActivity } from "@ui-chat-mira/core/durable-events";
import type { ChatMessagePart } from "../core";

export type ActivityAnchor = Extract<PublicActivity, { kind: "tool" | "child" }>;
export type ChildAnchor = Extract<ActivityAnchor, { kind: "child" }>;
export type RunOutcome = Extract<PublicActivity, { kind: "run_outcome" }>;
export type ActivityNode = { item: ActivityAnchor; children: ActivityNode[] };
export type ThinkingRow = { id: string; text: string; before: number };
export type ActivitySegment =
  | { kind: "content"; key: string; part: Exclude<ChatMessagePart, { type: "data" }> }
  | { kind: "activity"; key: string; items: ActivityAnchor[]; thinking: ThinkingRow[] }
  | { kind: "outcome"; key: string; item: RunOutcome };

export function readActivity(part: ChatMessagePart): PublicActivity | undefined {
  return part.type === "data" && part.name === "durable-activity" && isPublicActivity(part.value)
    ? part.value : undefined;
}

/** Group only adjacent activity anchors. A public text block is an ordering
 * boundary, not an invitation to move later work back into an earlier card. */
export function projectActivity(parts: ChatMessagePart[]) {
  const anchors = parts.flatMap(part => {
    const item = readActivity(part);
    return item?.kind === "tool" || item?.kind === "child" ? [item] : [];
  });
  const childLabels = new Map<number, { ordinal: number; owner: ChildAnchor }>();
  for (const item of anchors) {
    if (item.kind === "child" && !childLabels.has(item.conversationId)) {
      childLabels.set(item.conversationId, { ordinal: childLabels.size + 1, owner: item });
    }
  }
  const segments: ActivitySegment[] = [];
  let pending: Extract<ActivitySegment, { kind: "activity" }> | undefined;
  parts.forEach((part, index) => {
    if (part.type !== "data") {
      pending = undefined;
      segments.push({ kind: "content", key: part.type === "text" && part.id ? part.id : "content:" + index, part });
      return;
    }
    const item = readActivity(part);
    if (item?.kind === "model_thinking" || item?.kind === "tool" || item?.kind === "child") {
      if (!pending) {
        // The first live thought changes its native ID on commit. Keep the
        // viewport mounted so a reader scrolling back retains their position.
        const key = item.kind === "model_thinking" ? "thinking-window:" + segments.length : "activity:" + item.id;
        pending = { kind: "activity", key, items: [], thinking: [] };
        segments.push(pending);
      }
      if (item.kind === "model_thinking") {
        pending.thinking.push({ id: item.id, text: item.text, before: pending.items.length });
      } else {
        pending.items.push(item);
      }
    } else if (item?.kind === "run_outcome") {
      pending = undefined;
      // A successful direct answer needs no extra activity ornament.
      if (anchors.length || item.status !== "answered" || item.effectsUncertain)
        segments.push({ kind: "outcome", key: item.id, item });
    }
  });
  const outcomes = parts.flatMap(part => {
    const item = readActivity(part);
    return item?.kind === "run_outcome" ? [item] : [];
  });
  const turnProcess = projectTurnProcess(segments, outcomes, anchors);
  const generation = parts.map(readActivity).find(item => item?.kind === "generation");
  return { segments, childLabels, hasActivity: anchors.length > 0, turnProcess,
    generation: generation?.kind === "generation" ? generation : undefined,
    outcome: outcomes.length === 1 ? outcomes[0] : undefined };
}

/** Only a governed successful terminal with an exact native answer suffix can
 * establish the disclosure boundary. Old or incomplete projections stay flat. */
function projectTurnProcess(segments: ActivitySegment[], outcomes: RunOutcome[], anchors: ActivityAnchor[]) {
  const outcome = outcomes.length === 1 ? outcomes[0] : undefined;
  if (outcome?.status !== "answered" || outcome.answerEntryId === undefined || outcome.effectsUncertain) return undefined;
  const content = segments.filter(segment => segment.kind !== "outcome");
  const answerPrefix = `entry:${outcome.answerEntryId}:`;
  const isAnswer = (segment: ActivitySegment) => segment.kind === "content" &&
    segment.part.type === "text" && segment.part.id !== undefined &&
    segment.part.id.startsWith(answerPrefix) && /^\d+$/.test(segment.part.id.slice(answerPrefix.length));
  const answerStart = content.findIndex(isAnswer);
  if (answerStart <= 0 || !content.slice(answerStart).every(isAnswer)) return undefined;
  const process = content.slice(0, answerStart);
  const answer = content.slice(answerStart);
  if (!answer.some(segment => segment.kind === "content" && segment.part.type === "text" && segment.part.text.trim())) return undefined;
  return {
    key: `${outcome.id}:${outcome.answerEntryId}`,
    hasChildQuestion: anchors.some(item => item.kind === "tool" && item.toolId === "ask_parent" &&
      item.status === "completed" && item.entryId !== undefined &&
      anchors.some(owner => owner.kind === "child" && belongsTo(item, owner))),
    outcome,
    processKeys: new Set(process.map(segment => segment.key)),
    answerKeys: new Set(answer.map(segment => segment.key)),
    // A recovered local failure remains in the expandable process. Unsettled,
    // cancelled or uncertain anchors still prevent automatic disclosure collapse.
    collapsible: anchors.every(item => item.status === "completed" || item.status === "failed"),
  };
}

function belongsTo(item: ActivityAnchor, child: ChildAnchor) {
  if (child.parentConversationId === undefined || child.parentTaskId === undefined) return false;
  return item.kind === "child"
    ? item.parentConversationId === child.conversationId && item.parentTaskId !== undefined
    : item.conversationId === child.conversationId &&
      item.parentConversationId === child.parentConversationId &&
      item.parentTaskId === child.parentTaskId;
}

/** Only contiguous descendants can be nested. If another owner's event or
 * public prose interrupts the sequence, later anchors remain at their native
 * position and carry an explicit owner label. No inferred activity states. */
export function nestActivity(items: ActivityAnchor[]): ActivityNode[] {
  const result: ActivityNode[] = [];
  const stack: (ActivityNode & { item: ChildAnchor })[] = [];
  for (const item of items) {
    while (stack.length && !belongsTo(item, stack[stack.length - 1].item)) stack.pop();
    const node: ActivityNode = { item, children: [] };
    (stack.at(-1)?.children ?? result).push(node);
    if (item.kind === "child") stack.push(node as ActivityNode & { item: ChildAnchor });
  }
  return result;
}

export function flattenActivity(nodes: ActivityNode[]): ActivityAnchor[] {
  return nodes.flatMap(node => [node.item, ...flattenActivity(node.children)]);
}
