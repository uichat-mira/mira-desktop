import type { Context, Message, Models, ModelsRequestTransforms } from "pi-ai-durable";
import { beforeModelSend, assertModelSend } from "@/language-models/request-guard";
import { asksAboutPast, obsoleteEvidence, projectionVersion } from "@/memory/memory-evidence";
import { selectMemoryContext } from "@/memory/memory-selection";
import { resolveSearch, SESSION_SEARCH } from "@/tools/native/memory.tool";
import { memoryService } from "@/memory/runtime";
import type { MemoryProjectionState } from "@/memory/types";
import { createThreadMemoryContextPrompt } from "@/services/shared-nodes/thread-request-context-memory.resolver";
import { createThreadContextSummaryPrompt } from "@/services/shared-nodes/thread-context-summary.node";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol";
import { estimateMessageTokens, estimateTextTokens } from "@/services/context-budget";
import { messageText, packSystemPreface } from "../configured-context-window";
import type { DurableHostContext } from "./host-context";
import { currentMemoryScope, isMemoryTool } from "./memory-authority";
import { projectDurableContext } from "./configured-context";
import { projectPersona, redactSettings } from "./persona-projection";

function kind(m: NormalizedChatMessage) {
  if (m.role !== "system") return;
  if (m.memoryProjection) return m.memoryProjection;
  // Calls admitted before the host started tagging preface parts.
  if (m.content.startsWith(createThreadMemoryContextPrompt(""))) return "memory";
  if (m.content.startsWith(createThreadContextSummaryPrompt(""))) return "summary";
}

export function hasMemoryPreface(state: DurableHostContext) {
  return state.requestContextMessages?.some(kind) ?? false;
}

function live(state: DurableHostContext) {
  try {
    const scope = currentMemoryScope(state);
    if (!scope) return;
    const view = memoryService.projectionState(state.userId);
    if (view.enabled && view.access === scope.access) return view;
  } catch {
    // An unavailable store cannot validate a previously captured projection.
  }
}

function memoryText(view: MemoryProjectionState, question: string, remaining: number) {
  let requested: MemoryProjectionState["historical"] = [];
  if (asksAboutPast(question)) {
    // A unit shared by two policies does not identify either one. Include
    // withdrawn rows as disambiguators only, never as historical candidates.
    const terms = new Set(
      [
        ...question
          .slice(0, 800)
          .toLowerCase()
          .matchAll(/[a-z]{3,}|(?=([\p{Script=Han}]{2}))/gu),
      ]
        .map((m) => m[1] ?? m[0])
        .filter(
          (t) =>
            !/^(之前|以前|原先|原来|曾经|当时|历史|多少|什么|每分|分钟|小时|每天|限额|规则|previously|previous|used|the|what|was|for|per|minute|limit)$/.test(
              t,
            ),
        ),
    );
    const owners = new Map<string, string | null>();
    for (const record of view.excluded) {
      if (record.support) continue;
      const body = record.content.toLowerCase();
      for (const term of terms)
        if (body.includes(term)) {
          if (!owners.has(term)) owners.set(term, record.id);
          else if (owners.get(term) !== record.id) owners.set(term, null);
        }
    }
    const ranked = view.historical
      .map((record) => ({
        record,
        score: [...terms].filter(
          (term) =>
            owners.get(term) === record.id && record.content.toLowerCase().includes(term),
        ).length,
      }))
      .filter((item) => item.score)
      .sort(
        (a, b) => b.score - a.score || b.record.updatedAt.localeCompare(a.record.updatedAt),
      );
    requested = ranked.slice(0, 3).map(({ record }) => record);
  }
  const overhead = estimateMessageTokens({ role: "system", content: createThreadMemoryContextPrompt("") });
  const { content: text } = selectMemoryContext(view.current, null, requested, question, {
    remaining: remaining - overhead,
    measure: estimateTextTokens,
  });
  return text ? createThreadMemoryContextPrompt(text) : "";
}

function snapshot(state: DurableHostContext) {
  const view = live(state);
  const parts = state.requestContextMessages?.filter((m) => kind(m)) ?? [];
  let revoked =
    !view && (!!state.memoryScope?.access || parts.some((m) => kind(m) === "memory"));
  const history = state.messages.slice(0, -1).map((m) => ({ ...m, content: messageText(m) }));
  const scope = state.memoryScope;
  let processed: Set<string> | undefined;
  // Even a fresh run with memory switched off can reopen a source turn.
  // Consult only the idempotency ledger, never private facts or summaries.
  if (
    !view &&
    !revoked &&
    scope?.disabled &&
    !scope.temporary &&
    !scope.child &&
    !scope.scheduled &&
    !scope.knowledgeBaseId &&
    scope.userId === state.userId &&
    (scope.audience === "desktop" || scope.audience === "owner") &&
    history.length
  ) {
    try {
      processed = memoryService.processedTurns(
        state.userId,
        state.threadId,
        state.channelAccess,
      );
    } catch {
      revoked = true;
    }
  }
  const evidence = obsoleteEvidence(state.threadId, view?.excluded ?? [], history, processed);
  const affected = revoked || evidence.affected || history.some(evidence.omit);
  const current = messageText(state.messages.at(-1)!);
  const requestContextMessages = state.requestContextMessages?.flatMap(m => {
    const projection = kind(m);
    if (!projection) return evidence.contains(messageText(m)) ? [] : [m];
    if (!view || (projection === "summary" && (affected || evidence.contains(m.content)))) return [];
    return [{ ...m, memoryProjection: projection }];
  });
  const messages = state.messages.filter(
    (m, i) =>
      i === state.messages.length - 1 ||
      (!revoked && !evidence.omit({ ...m, content: messageText(m) })),
  );
  const input = { messages, requestContextMessages, persona: state.persona, contextPreferences: state.contextPreferences };
  const renderMemory = (remaining: number) => view ? memoryText(view, current, remaining) : "";
  return { view, input, renderMemory, hasPrivate: parts.length > 0, revoked, affected, evidence, current };
}

type Snapshot = ReturnType<typeof snapshot>;

// Pi persists the instructions section, including on retry and compaction.
// Only this whole host-owned section can request expansion. Neither user
// text nor the rendered records are scanned for placeholders.
const prefaceSlot = "[[mira:preface]]";
const instructions = (text: string) => `<instructions>\n${text}\n</instructions>`;

export function projectMemoryContext(
  state: DurableHostContext,
  model: Parameters<typeof projectDurableContext>[1],
  skills?: string,
) {
  const { input, renderMemory, hasPrivate } = snapshot(state);
  const result = projectDurableContext(input, model, skills, renderMemory);
  if (hasPrivate) result.systemPrompt = prefaceSlot;
  return result;
}

function projectInstructions(
  value: string,
  root: DurableHostContext["memoryPreface"],
  sessionId: string | undefined,
  { input, renderMemory }: Snapshot,
) {
  if (!root || !sessionId) return null;
  const isSlot = value === instructions(prefaceSlot);
  if (sessionId !== root.sessionId) return isSlot ? null : undefined;
  // Pre-slot Runs cannot prove the boundaries of their old root preface.
  // Only the host's admission record can supply the original budget.
  if (!isSlot || root.budget === undefined) return null;
  const system = packSystemPreface(input, root.budget, renderMemory, root.shares).map(messageText).join("\n\n");
  return system ? instructions(system) : null;
}

const compacted = "The conversation history before this point was compacted";
const summarizing = "context summarization assistant";

function projectRequest(
  context: Context,
  state: DurableHostContext,
  checks: Array<() => void>,
  projection: Snapshot,
  sessionId?: string,
): Context {
  const { view, hasPrivate, revoked, affected, evidence, current } = projection;
  const system = (value: string) => {
    if (evidence.contains(value)) {
      value = value.split("\n\n").filter((section) => !evidence.contains(section)).join("\n\n");
      if (evidence.contains(value)) return "";
    }
    return value;
  };
  const stale = (value: unknown) =>
    (affected || Boolean(view?.excluded.length)) &&
    evidence.contains(JSON.stringify(value) ?? "");
  const allowed = (tool: { name: string }) => !!view || !isMemoryTool(tool.name);
  const blocked = new Set<string>();
  for (const m of context.messages) {
    if (m.role === "toolResult" && (revoked || stale(m))) blocked.add(m.toolCallId);
    if (m.role === "assistant")
      for (const part of m.content) {
        if (part.type === "toolCall" && (!allowed(part) || revoked || stale(part)))
          blocked.add(part.id);
      }
  }
  const first = context.messages[0];
  const summary =
    first?.role === "system" &&
    typeof first.content === "string" &&
    first.content.startsWith("You are a " + summarizing);
  const messages: Message[] = [];
  for (const m of context.messages) {
    if (m.role === "system") {
      const content =
        typeof m.content === "string"
          ? system(m.content)
          : m.content.map((p) => (p.type === "text" ? { ...p, text: system(p.text) } : p));
      const sections =
        m.sections &&
        Object.fromEntries(
          Object.entries(m.sections).map(([k, v]) => {
            if (typeof v !== "string") return [k, v];
            if (k === "persona") return [k, projectPersona(state.runId, summary ? undefined : state.persona, v)];
            if (hasPrivate && k === "instructions") {
              const fresh = projectInstructions(v, state.memoryPreface, sessionId, projection);
              if (fresh !== undefined) return [k, summary ? null : fresh];
            }
            return [k, system(v)];
          }),
        );
      messages.push({
        ...m,
        content,
        ...(sections && { sections }),
        ...(m.toolsAdded && { toolsAdded: m.toolsAdded.filter(allowed) }),
        ...(m.toolsRemoved && { toolsRemoved: m.toolsRemoved.filter(allowed) }),
      });
    } else if (m.role === "user") {
      const text =
        typeof m.content === "string"
          ? m.content
          : m.content.map((p) => (p.type === "text" ? p.text : "")).join("");
      // Pi has already collapsed source boundaries in its compaction request.
      // Do not send a mixed transcript if we can no longer prove it current.
      if (
        summary &&
        (revoked || evidence.contains(text) || (affected && text.includes("<summary>")))
      ) {
        messages.push({ ...m, content: "<conversation>\n</conversation>" });
        continue;
      }
      if (summary && state.persona) {
        messages.push({ ...m, content: redactSettings(state.persona, text) });
        continue;
      }
      if (
        text !== current &&
        text.startsWith(compacted) &&
        (affected || evidence.contains(text))
      )
        continue;
      // The host timestamps only its passive history at zero. Never censor a
      // current user turn merely because it quotes an old fact.
      if (m.timestamp === 0 && (revoked || evidence.contains(text))) continue;
      messages.push(m);
    } else if (m.role === "assistant") {
      if (revoked) continue;
      const content = m.content.filter((p) =>
        p.type === "toolCall"
          ? !blocked.has(p.id)
          : !stale(p) && !(p.type === "text" && evidence.contains(p.text)),
      );
      if (content.length) messages.push({ ...m, content });
    } else if (m.role === "toolResult" && m.toolName === SESSION_SEARCH) {
      if (!view || blocked.has(m.toolCallId)) continue;
      let text = '{"candidates":[]}';
      const grant = resolveSearch(state, JSON.stringify(m.content));
      if (grant) {
        try {
          grant.check();
          checks.push(grant.check);
          text = grant.text;
        } catch {
          // A deleted message or expired fact invalidates the entire receipt.
        }
      }
      messages.push({ ...m, content: [{ type: "text", text }] });
    } else if (m.role !== "toolResult" || !blocked.has(m.toolCallId)) {
      messages.push(m);
    }
  }
  return {
    ...context,
    messages,
    ...(context.tools && { tools: context.tools.filter(allowed) }),
    ...(context.systemPrompt && { systemPrompt: system(context.systemPrompt) }),
  };
}

export function memoryModels(state: DurableHostContext, models: Models): Models {
  if (state.scheduleSource || (!state.roleCurrent && !state.memoryScope && !hasMemoryPreface(state)))
    return models;
  function prepare(context: Context, options?: ModelsRequestTransforms & { sessionId?: string }) {
    if (state.roleCurrent?.() === false) throw Error("Role revoked before request.");
    const checks: Array<() => void> = [];
    const projection = snapshot(state);
    const version = projection.view && projectionVersion(projection.view);
    function check() {
      if (state.roleCurrent?.() === false) throw Error("Role revoked before dispatch.");
      assertModelSend(options);
      for (const verify of checks) verify();
      if (!version) return;
      const view = live(state);
      if (!view || projectionVersion(view) !== version) {
        throw Error("Memory changed before dispatch. Retry with current context.");
      }
    }
    return {
      context: projectRequest(context, state, checks, projection, options?.sessionId),
      guard: {
        [beforeModelSend]: check,
        async transformHeaders(headers) {
          const result = options?.transformHeaders
            ? await options.transformHeaders(headers)
            : headers;
          check();
          return result;
        },
      } satisfies ModelsRequestTransforms & { [beforeModelSend]: () => void },
    };
  }
  const scoped: Models = Object.create(models);
  scoped.stream = (model, context, options) => {
    const p = prepare(context, options);
    return models.stream(model, p.context, Object.assign({}, options, p.guard));
  };
  scoped.streamSimple = (model, context, options) => {
    const p = prepare(context, options);
    return models.streamSimple(model, p.context, { ...options, ...p.guard });
  };
  scoped.complete = (model, context, options) =>
    scoped.stream(model, context, options).result();
  scoped.completeSimple = (model, context, options) =>
    scoped.streamSimple(model, context, options).result();
  return scoped;
}
