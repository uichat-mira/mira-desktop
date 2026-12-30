import { expect, it } from "vitest";
import { shareTokens, historyUnits, recentTurns, messageCost } from "./allocation";
import { planInputRoom } from "@/language-models/input-room";
import { projectConfiguredContextWindow, type ConfiguredContextInput } from "@/agent/configured-context-window";

it("returns unused portions without reserving an absent source", () => {
  expect(shareTokens(100, {
    history: { demand: 110, weight: 1 }, persona: { demand: 3, weight: 2 },
    memory: { demand: 200, weight: 1, limit: 5 }, background: { demand: 0, weight: 1 },
  })).toEqual({ history: 92, persona: 3, memory: 5, background: 0 });
  expect(shareTokens(30, { a: { demand: 90, weight: 2 }, b: { demand: 60, weight: 1 } }))
    .toEqual({ a: 20, b: 10 });
});

it("keeps every integer allocation bounded across seeded windows and priorities", () => {
  let seed = 117;
  const next = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
  for (let i = 0; i < 500; i++) {
    const space = next(200000);
    const demands = Array.from({length: 5}, () => ({ demand: next(90000), limit: next(120000), weight: 2 ** (next(3) - 1) }));
    const result = shareTokens(space, Object.fromEntries(demands.map((d, i) => [String(i), d])));
    const sum = Object.values(result).reduce((n, amount) => n + amount, 0);
    expect(sum).toBe(Math.min(space, demands.reduce((n, d) => n + Math.min(d.demand, d.limit), 0)));
    expect(demands.every((d, index) => Number.isInteger(result[index]) && result[index] >= 0 &&
      result[index] <= Math.min(d.demand, d.limit))).toBe(true);
  }
});

it("never cuts a question or its answer, including whitespace-heavy input", () => {
  const a = { role: "user" as const, content: " ".repeat(12000) + "A" };
  const b = { role: "assistant" as const, content: "B" };
  expect(messageCost(a)).toBeGreaterThan(3000);
  expect(recentTurns(historyUnits([a, b]), messageCost(a))).toEqual([]);
  expect(recentTurns(historyUnits([a, b]), messageCost(a) + messageCost(b))).toEqual([a, b]);
});

it("makes the former history and preface limits independently borrowable", () => {
  const model = { id: "fixture", contextWindow: 65536, maxTokens: 32768 };
  const memory = { role: "system" as const, memoryProjection: "summary" as const, content: "甲".repeat(4600) };
  const state: ConfiguredContextInput = {
    requestContextMessages: [memory],
    messages: [{ role: "user", content: "问".repeat(7500) }, {role:"assistant",content:"答".repeat(4400)}, {role:"user",content:"下一步"}],
  };
  const plan = projectConfiguredContextWindow(state, model);
  expect(plan.history).toEqual(state.messages.slice(0,-1));
  expect(plan.systemPrompt).toEqual(memory.content);
  expect(planInputRoom(model).inputTokens).toBeGreaterThan(32768);
  expect(planInputRoom(model, true).inputTokens).toBeLessThan(planInputRoom(model).inputTokens);
  const bounded = projectConfiguredContextWindow({ ...state, contextPreferences: {
    account: { history: {maxTokens: 6000}, memory: {maxTokens: 2000} },
    thread: { history: {maxTokens: 20000}, memory: {percent: 90} },
  } }, model);
  expect(bounded.history).toEqual([]);
  expect(bounded.systemPrompt).toBe("");
});
