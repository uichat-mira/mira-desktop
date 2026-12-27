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
import { messageText } from "../configured-context-window";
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

function memoryText(view: MemoryProjectionState, question: string) {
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
  const { content: text } = selectMemoryContext(view.current, null, requested, question);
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
  const prompt =
    view && parts.some((m) => kind(m) === "memory")
      ? memoryText(view, messageText(state.messages.at(-1)!))
      : "";
  const slots = parts.map((part, i) => ({
    part,
    marker: "[[mira:" + state.runId + ":" + i + "]]",
    content:
      kind(part) === "memory"
        ? prompt
        : !affected && view && !evidence.contains(part.content)
          ? part.content
          : "",
  }));
  return {
    view,
    slots,
    revoked,
    affected,
    evidence,
    current: messageText(state.messages.at(-1)!),
  };
}

// Budget the actual preface. Keep only host placeholders in Pi's mutable
// instructions so a recovered session cannot reuse the admission-time text.
export function projectMemoryContext(
  state: DurableHostContext,
  model: Parameters<typeof projectDurableContext>[1],
  skills?: string,
) {
  const { slots, revoked, evidence } = snapshot(state);
  const requestContextMessages = state.requestContextMessages?.flatMap((m) => {
    const slot = slots.find((s) => s.part === m);
    if (!slot) return evidence.contains(messageText(m)) ? [] : [m];
    return slot.content ? [{ ...m, content: slot.content, parts: undefined }] : [];
  });
  const messages = state.messages.filter(
    (m, i) =>
      i === state.messages.length - 1 ||
      (!revoked && !evidence.omit({ ...m, content: messageText(m) })),
  );
  const result = projectDurableContext({ messages, requestContextMessages, persona: state.persona }, model, skills);
  for (const slot of slots)
    if (slot.content) {
      result.systemPrompt = result.systemPrompt.replace(slot.content, () => slot.marker);
    }
  return result;
}

type Snapshot = ReturnType<typeof snapshot>;
const compacted = "The conversation history before this point was compacted";
const summarizing = "context summarization assistant";

function projectRequest(
  context: Context,
  state: DurableHostContext,
  checks: Array<() => void>,
  { view, slots, revoked, affected, evidence, current }: Snapshot,
): Context {
  const system = (value: string) => {
    // Isolate old host projections before inspecting other system sections.
    // Only the validated replacement may contain a dated historical fact.
    for (const { part, marker } of slots) {
      if (part.content) value = value.replaceAll(part.content, () => marker);
    }
    if (evidence.contains(value)) {
      value = value.split("\n\n").filter((section) => !evidence.contains(section)).join("\n\n");
      if (evidence.contains(value)) return "";
    }
    for (const { marker, content } of slots) value = value.replaceAll(marker, () => content);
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
          Object.entries(m.sections).map(([k, v]) => [
            k,
            k === "persona" && typeof v === "string"
              ? projectPersona(state.runId, summary ? undefined : state.persona, v)
              : typeof v === "string" ? system(v) : v,
          ]),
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
  if (state.scheduleSource || (!state.roleCurrent && !state.memoryScope && !state.requestContextMessages?.some(kind)))
    return models;
  function prepare(context: Context, options?: ModelsRequestTransforms) {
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
      context: projectRequest(context, state, checks, projection),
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
