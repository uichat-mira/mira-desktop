import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxToolCall } from "pi-ai-durable/providers/faux";
import { beforeEach, expect, test, vi } from "vitest";
import { resolveMainModel } from "./main-model";
import { isOutputBudgetFailure, OutputBudgetError } from "./output-budget";
import type { LanguageModelProtocol } from "@ui-chat-mira/core/language-models";

const fixture = vi.hoisted(() => ({
  api: "openai-completions" as LanguageModelProtocol,
  entry: {} as Record<string, unknown>,
  requests: [] as Record<string, unknown>[],
}));

// Only the repository and HTTP peer are substituted. Pi prepares every payload.
vi.mock("./repository", () => ({
  agentLanguageModelBindings: { get: () => ({ main: { providerId: "test", modelId: "audit" } }) },
  languageModelProviders: {
    resolve: () => ({
      id: "test", name: "isolated", apiKey: "fake", protocol: fixture.api,
      endpoint: "http://127.0.0.1:1/v1", models: [{ id: "audit", name: "audit", ...fixture.entry }],
    }),
  },
}));
vi.mock("@/services/model-network", async original => ({
  ...(await original<typeof import("@/services/model-network")>()),
  createProxyAwareFetch: () => async (_: unknown, init: RequestInit) => {
    fixture.requests.push(JSON.parse(String(init.body)));
    const reply = { id: "fixture", model: "audit", object: "chat.completion.chunk", created: 1 };
    const data = [
      { ...reply, choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] },
      { ...reply, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ].map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("");
    return new Response(data + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  },
}));

beforeEach(() => {
  fixture.requests.length = 0;
  fixture.api = "openai-completions";
  fixture.entry = { contextWindow: 8192, maxTokens: 2048 };
});

function input(characters = 32) {
  return { messages: [{ role: "user" as const, content: "a".repeat(characters), timestamp: 1 }] };
}

const proposal = { current: 8, persona: 0, history: 0, memory: 0, background: 0,
  omitted: 0, flexible: 3000, answer: 1024 };

function turnWithTools(count: number) {
  const calls = Array.from({ length: count }, (_, i) => fauxToolCall("inspect", { page: i }, { id: "page-" + i }));
  return { messages: [
    ...input().messages,
    fauxAssistantMessage(calls, { stopReason: "toolUse" }),
    ...calls.map(call => ({
      role: "toolResult" as const, toolCallId: call.id, toolName: call.name, timestamp: 3, isError: false,
      content: [{ type: "text" as const, text: "private".repeat(15) }],
    })),
  ] };
}

test("charges multiple complete receipts once, rejects the aggregate and keeps child room separate", async () => {
  const { models, sourceModel, outputGuard } = resolveMainModel(1);
  outputGuard.trackRoot("main");
  outputGuard.setPlan({ ...proposal, toolLimit: 70 });
  const child = outputGuard.trackChild("child", 125);
  const send = (count: number, sessionId = "main") =>
    models.completeSimple(sourceModel, turnWithTools(count), { sessionId, maxRetries: 0 });
  await send(2);
  expect(fixture.requests).toHaveLength(1);
  expect(outputGuard.receipt()).toMatchObject({ tools: 60, toolLimit: 70 });
  expect(outputGuard.toolResultRoom).toBe(10);
  outputGuard.consume(9);
  expect(outputGuard.toolResultRoom).toBe(1);
  await send(3, "child");
  expect(child.toolResultRoom()).toBe(35);
  child.consumeToolResult(10);
  expect(child.toolResultRoom()).toBe(25);
  expect(outputGuard.toolResultRoom).toBe(1);
  const rejected = await send(3);
  expect(rejected.stopReason).toBe("error");
  expect(fixture.requests).toHaveLength(2);
  expect(outputGuard.receipt()).toMatchObject({ tools: 90, deficit: 20, reduction: "tools" });
  expect(outputGuard.receipt()).not.toHaveProperty("wire");
  expect(JSON.stringify(outputGuard.receipt())).not.toMatch(/private|inspect|page/);
  await send(1);
  expect(outputGuard.receipt()?.wire).toBe(2048);
  expect(outputGuard.toolResultRoom).toBe(40);
});

test("expanded private material cannot hide behind a short earlier usage prefix or a late schema", async () => {
  const { models, sourceModel, outputGuard } = resolveMainModel(1);
  outputGuard.trackRoot("main");
  outputGuard.setPlan(proposal);
  const prior = fauxAssistantMessage("ack");
  prior.usage.input = prior.usage.totalTokens = 5;
  const options = { maxRetries: 0, sessionId: "main" };
  const ctx = { messages: [...input(13300).messages, prior, ...input().messages] };
  const stale = await models.completeSimple(sourceModel, ctx, options);
  expect(stale.stopReason).toBe("error");
  expect(outputGuard.receipt()?.input).toBeGreaterThan(3800);
  const late = await models.completeSimple(sourceModel, input(), { ...options,
    onPayload: payload => ({ ...(payload as object), tools: [{ name: "private-schema", description: "x".repeat(14800) }] }),
  });
  expect(late.stopReason).toBe("error");
  expect(outputGuard.receipt()?.schemas).toBeGreaterThan(4096);
  expect(JSON.stringify(outputGuard.receipt())).not.toContain("private-schema");
  expect(fixture.requests).toHaveLength(0);
});

const protocols = ["openai-completions", "openai-responses", "anthropic-messages"] as const;
test.each(protocols)("blocks a starved %s generation before fetch", async api => {
  fixture.api = api;
  const { models, sourceModel } = resolveMainModel(1);
  const reply = await models.completeSimple(sourceModel, input(14350), { maxRetries: 0 });
  expect(fixture.requests).toHaveLength(0);
  expect(reply.stopReason).toBe("error");
  expect(reply.errorMessage).toMatch(/output budget/i);
});

test("distinguishes a user's small valid request from a reduction at the adapter", async () => {
  const binding = resolveMainModel(1, { maxTokens: 64 });
  await binding.models.completeSimple(binding.sourceModel, input());
  expect(fixture.requests[0]).toMatchObject({ max_completion_tokens: 64 });
  const normal = resolveMainModel(1);
  await normal.models.completeSimple(normal.sourceModel, input(9100));
  expect(fixture.requests[1]).toMatchObject({ max_completion_tokens: 1496 });
  await normal.models.completeSimple(normal.sourceModel, input(14135));
  expect(fixture.requests).toHaveLength(2);
});

test("a protocol floor must not lift an explicit upper bound", async () => {
  fixture.api = "openai-responses";
  const { models, sourceModel } = resolveMainModel(1, { maxTokens: 8 });
  await models.completeSimple(sourceModel, input());
  expect(fixture.requests).toHaveLength(0);
});

test.each([1024, 1536, 2047, 2048])("checks both legacy Claude budgets at %i tokens", async maxTokens => {
  fixture.api = "anthropic-messages";
  fixture.entry = { reasoning: true, contextWindow: 8192, maxTokens };
  const { models, sourceModel } = resolveMainModel(1);
  const reply = await models.completeSimple(sourceModel, input(), { reasoning: "low" });
  if (maxTokens === 2048) {
    expect(fixture.requests[0]).toMatchObject({
      max_tokens: 2048, thinking: { type: "enabled", budget_tokens: 1024 },
    });
  } else {
    expect(fixture.requests).toHaveLength(0);
    expect(reply.errorMessage).toMatch(/output budget/i);
  }
});

test("accepts an ordinary reduction of a short answer without a thinking budget", async () => {
  const { models, sourceModel } = resolveMainModel(1, { maxTokens: 513 });
  await models.completeSimple(sourceModel, input(12544));
  expect(fixture.requests[0]).toMatchObject({ max_completion_tokens: 512 });
});

test("a known window with no output cap still needs room for a reply", async () => {
  fixture.entry = { contextWindow: 8192 };
  const { models, sourceModel } = resolveMainModel(1);
  const rejected = await models.completeSimple(sourceModel, input(28665));
  expect(fixture.requests).toHaveLength(0);
  expect(rejected.errorMessage).toMatch(/output budget/i);
  await models.completeSimple(sourceModel, input());
  expect(fixture.requests).toHaveLength(1);
  expect(fixture.requests[0]).not.toHaveProperty("max_completion_tokens");
});

test.each(["openai-completions", "openai-responses"] as const)(
  "%s leaves an unknown output unspecified while retaining explicit per-call limits", async api => {
    fixture.api = api;
    fixture.entry = {};
    const { models, sourceModel } = resolveMainModel(1);
    await models.completeSimple(sourceModel, input());
    expect(fixture.requests).toHaveLength(1);
    for (const key of ["max_output_tokens", "max_tokens", "max_completion_tokens"]) {
      expect(fixture.requests[0]).not.toHaveProperty(key);
    }
    await models.completeSimple(sourceModel, input(), { maxTokens: 600 });
    expect(fixture.requests[1][api === "openai-responses" ? "max_output_tokens" : "max_completion_tokens"]).toBe(600);
  },
);

test("a caller-specified Claude summary cap includes thinking without changing the registered model", async () => {
  fixture.api = "anthropic-messages";
  fixture.entry = { reasoning: true, contextWindow: 32768, maxTokens: 8192 };
  const { models, sourceModel } = resolveMainModel(1);
  await models.completeSimple(sourceModel, input(), { maxTokens: 4096, reasoning: "low" });
  expect(fixture.requests[0]).toMatchObject({
    max_tokens: 4096, thinking: { type: "enabled", budget_tokens: 2048 },
  });
  expect(sourceModel.maxTokens).toBe(8192);
});

test("checks a template's shared reasoning allowance after the last payload hook", async () => {
  fixture.entry = { reasoning: true, contextWindow: 32768, maxTokens: 4096 };
  const { models, sourceModel } = resolveMainModel(1);
  const model = {
    ...sourceModel, api: "openai-completions" as const,
    compat: { thinkingFormat: "chat-template" as const, chatTemplateKwargs: { amount: { $var: "thinking.budget" as const } } },
  };
  await models.completeSimple(model, input(), { reasoning: "low" });
  expect(fixture.requests[0]).toMatchObject({ chat_template_kwargs: { amount: 2048 } });
  await models.completeSimple(model, input(), {
    reasoning: "low", onPayload: payload => ({ ...payload as object, chat_template_kwargs: { amount: 4096 } }),
  });
  expect(fixture.requests).toHaveLength(1);
});

test("a replacement payload cannot silently discard a real output cap", async () => {
  const { models, sourceModel } = resolveMainModel(1);
  await models.completeSimple(sourceModel, input(), {
    onPayload: payload => {
      const body = { ...payload as Record<string, unknown> };
      delete body.max_completion_tokens;
      return body;
    },
  });
  expect(fixture.requests).toHaveLength(0);
});

test("the final hook cannot increase the application limit or expose the prompt in errors", async () => {
  const { models, sourceModel } = resolveMainModel(1, { maxTokens: 256 });
  const reply = await models.completeSimple(sourceModel, input(), {
    onPayload: payload => ({ ...payload as object, max_completion_tokens: 500 }),
  });
  expect(fixture.requests).toHaveLength(0);
  expect(reply.errorMessage).not.toContain("aaaaaaaaaaaaa");
});

test("unknown Claude ceiling stays a configuration error", () => {
  fixture.api = "anthropic-messages";
  fixture.entry = {};
  expect(() => resolveMainModel(1)).toThrow(/maximum output/i);
});

test.each(["manual", "blocking"] as const)("preserves a native %s compaction's budget outcome", async mode => {
  if (mode === "manual") fixture.entry = {};
  const { models, model } = resolveMainModel(1);
  const harness = await Harness.open(new MemoryStorage(), {
    registry: createRegistry(), models,
    settings: {
      extensions: [], stream: { maxRetries: 0 }, retry: { enabled: false },
      compaction: { enabled: true, reserveTokens: 1024, keepRecentTokens: 80, backgroundTokens: 0 },
    },
  }, ctx);
  try {
    const c = await harness.createConversation({
      ownership: { kind: "ownerless" }, agent: { model, maxTurns: 1 },
    }, ctx);
    for (let n = 0; n < 4; n++) {
      const prior = [
        { role: "user" as const, content: "history ".repeat(mode === "manual" ? 150 : 1000), timestamp: 1 },
        fauxAssistantMessage("answer " + n),
      ];
      for (const message of prior) {
        await (await c.submit({ type: "write", entry: { kind: "test.history", model: [message] } }, ctx)).wait(ctx);
      }
    }
    const submit = async () => (await c.submit({ type: "input", content: "Continue", whenBusy: "reject" }, ctx)).wait(ctx);
    if (mode === "blocking") {
      const result = await submit();
      expect(fixture.requests).toHaveLength(0);
      expect(isOutputBudgetFailure(result)).toBe(true);
      expect(isOutputBudgetFailure({ ...result, detail: "untrusted " + new OutputBudgetError().message })).toBe(false);
      return;
    }
    await c.compact(undefined, ctx);
    await c.waitForIdle(ctx);
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0].max_completion_tokens).toBe(Math.floor(0.8 * 1024));
    const result = await submit();
    expect(result.status).toBe("done");
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.requests[1]).not.toHaveProperty("max_completion_tokens");
  } finally {
    await harness.close(ctx);
  }
});

test("a child and an explicit summary must not replace the root generation's numeric receipt", async () => {
  const { models, sourceModel, outputGuard } = resolveMainModel(1);
  outputGuard.trackRoot("root");
  await models.completeSimple(sourceModel, input(9100), { sessionId: "root" });
  await models.completeSimple(sourceModel, input(500), { sessionId: "child" });
  await models.completeSimple(sourceModel, input(500), { sessionId: "root", maxTokens: 180 });
  expect(fixture.requests).toHaveLength(3);
  expect(outputGuard.reply).toEqual({ input: 2600, requested: 2048, clamped: 1496, wire: 1496, thinking: 0 });
});
