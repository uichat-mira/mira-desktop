import { resolveContextPreferences, type ContextPreferenceLayers } from "@ui-chat-mira/core/context-preferences";
import { planInputRoom } from "@/language-models/input-room";
import { trimHistoricalAttachmentsForProvider } from "@/services/chat-attachment-history";
import { historyUnits, messageCost, messagesCost, recentTurns, shareTokens } from "@/services/context-budget/allocation";
import { estimatePersonaTokens, type PersonaSnapshot } from "./persona-expression";
import { getNormalizedMessageText, type NormalizedChatMessage as Message } from "@/services/provider-proxy.message-protocol";

export type ConfiguredContextInput = {
  messages: Message[];
  requestContextMessages?: Message[];
  persona?: PersonaSnapshot;
  contextPreferences?: ContextPreferenceLayers;
};
export type ConfiguredContextModel = Parameters<typeof planInputRoom>[0] & { id: string };
export type PrefaceShares = { memory: number; background: number };

export const messageText = (message: Message) => getNormalizedMessageText(message) || message.content;
const unsupported = (message: Message) => message.parts?.some(part => part.type !== "text");

export class ContextSpaceError extends Error {
  constructor(readonly deficit: number) {
    super("Required native conversation context exceeds the model window. 还差 " + deficit + " 个估算 token，请缩短内容、调整限制或切换模型。");
  }
}

type Renderer = (remaining: number) => string;
function preface(state: ConfiguredContextInput) {
  const items = [...(state.requestContextMessages ?? []), ...state.messages.slice(0, -1).filter(m => m.role === "system")]
    .filter(m => m.requestContextScope !== "agent-execution");
  return {
    memory: [...items.filter(m => m.memoryProjection === "memory"), ...items.filter(m => m.memoryProjection === "summary")],
    background: items.filter(m => !m.memoryProjection),
  };
}

function whole(items: Message[], space: number, render?: Renderer) {
  const kept: Message[] = [];
  for (const item of items) {
    if (space <= 0) break;
    const selected = render && item.memoryProjection === "memory"
      ? { ...item, content: render(space), parts: undefined } : item;
    if (!selected.content) continue;
    const cost = messageCost(selected);
    if (cost > space) continue;
    kept.push(selected);
    space -= cost;
  }
  return kept;
}

// The private slot is re-authorized and re-rendered at every dispatch.
// Old, already-admitted runs only recorded a combined allowance.
export function packSystemPreface(state: ConfiguredContextInput, limit: number, render?: Renderer, shares?: PrefaceShares) {
  const { memory, background } = preface(state);
  const selected = whole(memory, Math.min(limit, shares?.memory ?? limit), render);
  const room = Math.min(limit - messagesCost(selected), shares?.background ?? limit);
  return [...selected, ...whole(background, room)];
}

type PersonaBudgetOptions = {
  limit?: number | null;
  historyTokens?: number;
  demand?: number;
  minimum?: number;
};

function allocate(state: ConfiguredContextInput, model: ConfiguredContextModel, options: PersonaBudgetOptions, render?: Renderer) {
  const messages = state.messages.filter(m => m.requestContextScope !== "agent-execution");
  const latest = messages.at(-1);
  if (!latest) throw Error("Native candidate requires a current user text turn.");
  const layers = state.contextPreferences ?? { account: {}, thread: {} };
  const room = planInputRoom(model, layers.thread.preferAnswer ?? layers.account.preferAnswer);
  const current = messageCost(latest);
  const persona = state.persona ? estimatePersonaTokens(state.persona.text) : 0;
  const core = options.minimum ?? 0;
  const accepted = options.historyTokens ?? 0;
  const mandatory = current + persona + accepted + core;
  // The same accepted history consumes the same section ceiling in a
  // formal thread and a preview. Do not deduct it twice for percentages.
  // A compiled draft already includes its required speaker. Keep the
  // denominator stable when re-projecting the optional remainder.
  const fixedPersona = state.persona?.allocation?.minimum ?? persona + core;
  const flexible = Math.max(0, room.inputTokens - current - fixedPersona);
  const space = Math.max(0, room.inputTokens - mandatory);
  const rules = resolveContextPreferences(layers, flexible, !!model.contextWindow);
  const maxPersona = Math.min(options.limit ?? Infinity, rules.persona.limit ?? Infinity);
  const maxHistory = rules.history.limit ?? Infinity;
  const deficit = Math.max(0, mandatory - room.inputTokens, accepted - maxHistory, Math.max(persona, core) - maxPersona);
  const turns = historyUnits(messages.slice(0, -1));
  const { memory, background } = preface({ ...state, messages });
  const costs = {
    history: turns.reduce((n, unit) => n + unit.cost, 0),
    memory: messagesCost(memory), background: messagesCost(background),
  };
  const allowed = Math.max(0, maxPersona - core);
  const demand = options.demand === undefined ? 0 : Math.max(0, options.demand - core);
  // At equal priority protect the latest complete exchange. Otherwise a
  // small optional field can leave a large indivisible turn just outside
  // its share, wasting that entire share and breaking continuity.
  const newest = turns[0];
  const competing = Math.max(demand ? rules.persona.weight : 0, costs.memory ? rules.memory.weight : 0,
    costs.background ? rules.background.weight : 0);
  const held = newest?.items[0]?.role === "user" && newest.items.at(-1)?.role === "assistant" &&
    rules.history.weight >= competing && newest.cost <= Math.min(space, maxHistory) ? newest.cost : 0;
  const shares = shareTokens(space - held, {
    history: { demand: costs.history - held, weight: rules.history.weight, limit: maxHistory - held },
    memory: { demand: costs.memory, ...rules.memory },
    background: { demand: costs.background, ...rules.background },
    persona: { demand, limit: allowed, weight: rules.persona.weight },
  });
  const material = {
    history: recentTurns(turns, held + shares.history),
    memory: whole(memory, shares.memory, render),
    background: whole(background, shares.background),
  };
  // Return the cost of indivisible units that did not fit. Do not truncate
  // text, detach summary provenance or replay a partial earlier turn.
  const keys = ["memory", "history", "background"] as const;
  const used = (key: typeof keys[number]) => messagesCost(material[key]);
  let unused = space - shares.persona - used("history") - used("memory") - used("background");
  for (const key of [...keys].sort((a, b) => rules[b].weight - rules[a].weight)) {
    const currentCost = used(key);
    if (!unused || (!render && currentCost === costs[key])) continue;
    const available = Math.min(currentCost + unused, rules[key].limit ?? Infinity);
    if (available <= currentCost) continue;
    const expanded = key === "history" ? recentTurns(turns, available)
      : key === "memory" ? whole(memory, available, render) : whole(background, available);
    if (messagesCost(expanded) > currentCost) {
      material[key] = expanded;
      unused -= used(key) - currentCost;
    }
  }
  const retained = used("history");
  const prefaceBudget = Math.max(0, room.inputTokens - current - persona - retained - accepted);
  const memoryLimit = Math.min(rules.memory.limit ?? Infinity, prefaceBudget - used("background"));
  const prefaceShares = { memory: Math.max(0, memoryLimit), background: used("background") };
  return {
    latest, history: material.history, system: [...material.memory, ...material.background],
    prefaceBudget, prefaceShares, deficit,
    sectionLimited: rules.persona.limit !== undefined && rules.persona.limit < core,
    available: Math.min(maxPersona, core + shares.persona + unused),
    ceiling: Math.max(0, Math.min(maxPersona, room.inputTokens - current - accepted - used("memory"))),
    allocation: {
      current, persona, history: retained + accepted, memory: used("memory"), background: used("background"),
      omitted: (state.persona?.allocation?.omitted ?? 0) + Math.max(0, costs.history + costs.memory + costs.background - retained - used("memory") - used("background")),
      flexible, answer: room.answerTokens, ...(rules.tools.limit !== undefined && { toolLimit: rules.tools.limit }),
    },
  };
}

export function planPersonaWindow(state: ConfiguredContextInput, model: ConfiguredContextModel, options: PersonaBudgetOptions = {}) {
  const input = { ...state, persona: undefined, messages: trimHistoricalAttachmentsForProvider(state.messages) };
  const { available, ceiling, deficit, allocation, sectionLimited } = allocate(input, model, options);
  return { available: deficit ? 0 : available, ceiling: deficit ? 0 : Math.max(available, ceiling), deficit, allocation, sectionLimited };
}

export function projectConfiguredContextWindow(
  state: ConfiguredContextInput, model: ConfiguredContextModel, allowCurrentImages = false, renderMemory?: Renderer,
) {
  const preface = (state.requestContextMessages ?? []).filter(m => m.requestContextScope !== "agent-execution");
  const messages = state.messages.filter(m => m.requestContextScope !== "agent-execution");
  const latest = messages.at(-1);
  if (!latest || latest.role !== "user" || (!messageText(latest).trim() && !(allowCurrentImages && latest.parts?.some(p => p.type === "image"))))
    throw Error("Native candidate requires a current user text turn.");
  if ([...preface, ...messages.slice(0, -1)].some(unsupported) || (!allowCurrentImages && unsupported(latest)) || latest.parts?.some(p => p.type === "file"))
    throw Error("Native candidate has not verified multimodal conversation context.");
  if (preface.some(m => m.role !== "system")) throw Error("Unexpected non-system thread request context.");
  const { system, history, prefaceBudget, prefaceShares, deficit, allocation } = allocate(state, model, {}, renderMemory);
  // Admission checks the target. Previously accepted standalone requests
  // still get Pi’s final wire decision when only its safety margin is tight.
  if (deficit && (state.persona || (model.contextWindow && allocation.current >= model.contextWindow)))
    throw new ContextSpaceError(deficit);
  return { systemPrompt: system.map(messageText).join("\n\n"), latest, history, prefaceBudget, prefaceShares, allocation, deficit };
}
