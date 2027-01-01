import { expect, it } from "vitest";
import { projectConfiguredContextWindow } from "@/agent/configured-context-window";
import { planInputRoom } from "@/language-models/input-room";
import { messagesCost } from "./allocation";
import * as budget from "./index";

it("exposes estimators without a second policy or packing entry point", () => {
  expect(budget).not.toHaveProperty("contextBudgetService");
  expect(budget).not.toHaveProperty("getContextBudgetPolicy");
  const message = { role: "user" as const, content: "你好" };
  expect(budget.estimateMessagesTokens([message])).toBe(budget.estimateMessageTokens(message));
  expect(budget.estimateMessageTokens(message)).toBeGreaterThan(budget.estimateTextTokens(message.content));
});

it("packs whole exchanges and background against capacity independently of model aliases", () => {
  const old = [
    { role: "user" as const, content: "问".repeat(5000) },
    { role: "assistant" as const, content: "答".repeat(5000) },
  ];
  const recent = [
    { role: "user" as const, content: "上一问" },
    { role: "assistant" as const, content: "上一答" },
  ];
  const latest = { role: "user" as const, content: "继续" };
  const large = { role: "system" as const, content: "资料".repeat(5000) };
  const small = { role: "system" as const, content: "说明" };
  const input = { messages: [...old, ...recent, latest], requestContextMessages: [large, small] };
  for (const id of ["unlisted", "qwen2.5:relay", "gpt-4o-relay"]) {
    const model = { id, contextWindow: 0, maxTokens: 16384 };
    const plan = projectConfiguredContextWindow(input, model);
    expect(plan.latest).toEqual(latest);
    expect(plan.history).toEqual(recent);
    expect(plan.systemPrompt).toBe(small.content);
    expect(plan.allocation.omitted).toBe(messagesCost([...old, large]));
    expect(messagesCost([small, ...plan.history, plan.latest])).toBeLessThanOrEqual(planInputRoom(model).inputTokens);

    const wide = projectConfiguredContextWindow(input, { ...model, contextWindow: 65536 });
    expect(wide.history).toEqual([...old, ...recent]);
    expect(wide.systemPrompt).toBe([large.content, small.content].join("\n\n"));
    expect(wide.allocation.omitted).toBe(0);
  }
});
