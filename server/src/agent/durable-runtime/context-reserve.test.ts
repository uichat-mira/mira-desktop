import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxAssistantMessage, fauxProvider, fauxText, type FauxResponseFactory } from "pi-ai-durable/providers/faux";
import { call, exposure, marker, registerDurableFixture, task, turn } from "./durable-test-fixture";
import { threadService } from "@/services/thread.service";
import { finishAgentRunControl, startAgentRunControlLease } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { agentRunStore } from "../run-store";
import { openPreparedDurableMain } from "./candidate";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { CompactionEntry, createRegistry, DEFAULT_COMPACTION_POLICY, defineExtension, defineTool, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import { obj } from "@earendil-works/pi-schema";
import * as network from "@/services/model-network";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { languageModelProviders } from "@/language-models/repository";
import { resolveMainModel } from "@/language-models/main-model";
import { isOutputBudgetFailure } from "@/language-models/output-budget";
import { planInputRoom } from "@/language-models/input-room";
import { childCompaction, durableCompaction } from "./context-reserve";

const ref = { provider: "isolated", modelId: "org/test" };
const key = ref.provider + "/" + ref.modelId;

function fixture(contextWindow = 8192, maxTokens = 2048) {
  const models = createModels();
  const peer = fauxProvider({ provider: ref.provider, models: [{ id: ref.modelId, contextWindow, maxTokens }] });
  models.setProvider(peer.provider);
  return { peer, models, model: ref, childModel: { ...ref } };
}

test("uses the actual provider and full model id, independent child hints, and one global switch", () => {
  const binding = fixture(65536, 16384);
  const source = binding.peer.getModel();
  const root = durableCompaction(binding, false, { recentTokens: 23000, growthTokens: 3000, preferAnswer: true });
  const child = childCompaction(ref, source, "read a single result");
  expect(root.enabled).toBe(false);
  expect(root).toMatchObject({
    reserveTokens: source.contextWindow - planInputRoom(source, true).inputTokens,
    keepRecentTokens: 26000, backgroundTokens: 23000,
  });
  expect(child).toEqual({ modelOverrides: { [key]: {
    reserveTokens: source.contextWindow - planInputRoom(source).inputTokens,
    keepRecentTokens: DEFAULT_COMPACTION_POLICY.keepRecentTokens, backgroundTokens: DEFAULT_COMPACTION_POLICY.backgroundTokens,
  } } });
  expect(durableCompaction(fixture(0, 0), true)).toEqual({ enabled: true });
  expect(childCompaction(ref, undefined, "")).toBeUndefined();
});

test("does not double reserve output or schedule background work inside the retained tail", () => {
  for (const window of [1024, 4096, 8192, 65536, 131072, 1048576]) {
    for (const maxTokens of [0, 64, Math.floor(window / 2)]) {
      const binding = fixture(window, maxTokens);
      const ceiling = planInputRoom(binding.peer.getModel()).inputTokens;
      const policy = durableCompaction(binding, true, { recentTokens: window, growthTokens: window });
      expect(window - policy.reserveTokens!).toBe(ceiling);
      expect(policy.keepRecentTokens).toBeGreaterThanOrEqual(0);
      expect(policy.keepRecentTokens).toBeLessThanOrEqual(Math.max(0, ceiling - 1));
      expect(policy.backgroundTokens).toBe(0);
    }
  }
});

async function exercise(tokens: number, options: { noCut?: boolean; overflow?: number } = {}) {
  const binding = fixture();
  const { peer, models } = binding;
  const compaction = durableCompaction(binding, true);
  const harness = await Harness.open(new MemoryStorage(), {
    registry: createRegistry(), models, settings: { extensions: [], retry: { enabled: false }, compaction },
  }, ctx);
  const generations: string[] = [];
  let summaries = 0;
  const reply: FauxResponseFactory = (context, settings) => {
    if (settings?.maxTokens !== undefined) {
      summaries++;
      return fauxAssistantMessage("SYNTHETIC_SUMMARY");
    }
    generations.push(JSON.stringify(context.messages));
    if (generations.length <= (options.overflow ?? 0)) {
      return fauxAssistantMessage("", { stopReason: "error", errorMessage: "Your input exceeds the context window of this model" });
    }
    return fauxAssistantMessage("done");
  };
  peer.setResponses(Array(5).fill(reply));
  try {
    const c = await harness.createConversation({ ownership: { kind: "ownerless" }, agent: { model: ref } }, ctx);
    const content = options.noCut ? "single input ".repeat(tokens) : "continue";
    if (!options.noCut) {
      // Pi counts the last measured prefix plus unmeasured messages. Make
      // the tail large enough for the native selector to find a cut.
      const prior = fauxAssistantMessage("recent answer ".repeat(470));
      const input = tokens - estimateTextTokens(content);
      prior.usage = { ...prior.usage, input, totalTokens: input };
      const history = [{ role: "user" as const, content: "OLD_PREFIX", timestamp: 1 }, prior];
      for (const message of history) {
        await (await c.submit({ type: "write", entry: { kind: "test.history", model: [message] } }, ctx)).wait(ctx);
      }
    }
    const result = await (await c.submit({ type: "input", content, whenBusy: "reject" }, ctx)).wait(ctx);
    await c.waitForIdle(ctx);
    const reasons = (await c.context(ctx)).entries.filter(CompactionEntry.is).map(e => e.data.reason);
    return { generations, summaries, reasons, status: result.status };
  } finally {
    await harness.close(ctx);
  }
}

test("honors exact thresholds, background writes and blocking compaction in the native harness", async () => {
  const limit = planInputRoom(fixture().peer.getModel()).inputTokens;
  const lead = durableCompaction(fixture(), true).backgroundTokens!;
  const exact = await exercise(limit - lead);
  expect(exact.summaries).toBe(0);
  const inFlight = await exercise(limit);
  expect(inFlight.reasons).toEqual(["threshold"]);
  expect(inFlight.generations[0]).toContain("OLD_PREFIX");
  expect(inFlight.generations[0]).not.toContain("SYNTHETIC_SUMMARY");
  const blocked = await exercise(limit + 1);
  expect(blocked.reasons).toEqual(["threshold"]);
  expect(blocked.generations[0]).not.toContain("OLD_PREFIX");
  expect(blocked.generations[0]).toContain("SYNTHETIC_SUMMARY");
});

test("only Pi retries an overflow and only once when a cut exists", async () => {
  const limit = planInputRoom(fixture().peer.getModel()).inputTokens;
  const lead = durableCompaction(fixture(), true).backgroundTokens!;
  for (const overflow of [1, 2]) {
    const outcome = await exercise(limit - lead, { overflow });
    expect(outcome.status).toBe(overflow === 1 ? "done" : "unanswered");
    expect(outcome.reasons).toEqual(["overflow"]);
    expect(outcome.summaries).toBe(1);
    expect(outcome.generations).toHaveLength(2);
    expect(outcome.generations[1]).toContain("SYNTHETIC_SUMMARY");
  }
  const single = await exercise(limit, { noCut: true, overflow: 1 });
  expect(single.status).toBe("unanswered");
  expect(single.summaries).toBe(0);
  expect(single.generations).toHaveLength(1);
});

describe("native run", () => {
  let root: string;
  registerDurableFixture(dir => { root = dir; });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  test.each([true, false])("blocks an oversized indivisible tool result without replay (auto=%s)", async enabled => {
    vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", crypto.randomUUID());
    const requests: string[] = [];
    vi.spyOn(network, "createProxyAwareFetch").mockReturnValue(async (_, init) => {
      requests.push(String(init?.body));
      const tool = { id: "local-read", index: 0, type: "function", function: { name: "read_once", arguments: "{}" } };
      const delta = requests.length === 1 ? { role: "assistant", tool_calls: [tool] } : { role: "assistant", content: "Keep goal." };
      const chunk = {
        id: "fixture", model: "isolated", object: "chat.completion.chunk", created: 1,
        choices: [{ index: 0, delta, finish_reason: requests.length === 1 ? "tool_calls" : "stop" }],
      };
      return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const p = fixtureMainModel(1, "http://127.0.0.1:1/v1", "isolated");
    languageModelProviders.update(1, p.id, {
      name: p.name, endpoint: p.endpoint, protocol: p.protocol,
      models: p.models.map(m => ({ ...m, contextWindow: 8192, maxTokens: 2048 })),
    });
    const binding = resolveMainModel(1);
    const registry = createRegistry();
    let calls = 0;
    const tool = defineTool({
      name: "read_once", description: "Produce one indivisible receipt.", parameters: obj({}),
      async execute() {
        calls++;
        return { output: [{ type: "text", text: "OVERSIZED_RECEIPT".repeat(2400) }] };
      },
    });
    const extension = defineExtension({ name: "test.receipt", tools: [tool] });
    registry.install(extension);
    const harness = await Harness.open(new MemoryStorage(), {
      models: binding.models, registry,
      settings: { compaction: durableCompaction(binding, enabled), retry: { enabled: false }, stream: { maxRetries: 0 } },
    }, ctx);
    try {
      const c = await harness.createConversation({
        ownership: { kind: "ownerless" }, agent: { model: binding.model, extensions: [extension], maxTurns: 3 },
      }, ctx);
      const result = await (await c.submit({ type: "input", content: "Read once.", whenBusy: "reject" }, ctx)).wait(ctx);
      expect(calls).toBe(1);
      expect(isOutputBudgetFailure(result)).toBe(true);
      expect(requests.join("")).not.toContain("OVERSIZED_RECEIPT");
      expect(requests).toHaveLength(enabled ? 2 : 1);
    } finally {
      await harness.close(ctx);
    }
  });

  test.each([
    { enabled: true, sameModel: false }, { enabled: false, sameModel: false },
    { enabled: true, sameModel: true }, { enabled: false, sameModel: true },
  ])("uses its own window and obeys the switch ($enabled, same model $sameModel)", async ({ enabled, sameModel }) => {
    const models = createModels();
    const provider = "local-test";
    const mainId = sameModel ? "narrow" : "wide";
    const peer = fauxProvider({ provider, models: [
      { id: "wide", contextWindow: 65536, maxTokens: 4096 },
      { id: "narrow", contextWindow: 16384, maxTokens: 4096 },
    ] });
    models.setProvider(peer.provider);
    let delegated = false;
    let reads = 0;
    const summarised: string[] = [];
    const reply: FauxResponseFactory = (_, options, _state, model) => {
      if (options?.maxTokens !== undefined) {
        summarised.push(model.id);
        return fauxAssistantMessage("Retain read result " + marker);
      }
      if (model.id === mainId && !delegated) {
        delegated = true;
        return turn(call("delegate", "delegate_task", task));
      }
      if (model.id === "narrow" && reads < 6) {
        return fauxAssistantMessage([
          fauxText("sample paragraph ".repeat(500)), call("read-" + reads++, "read", { path: "note.txt" }),
        ], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage(marker);
    };
    peer.setResponses(Array(20).fill(reply));
    const thread = threadService.createThread({ userId: 1, title: "Isolated windows" });
    const messages = [{ role: "user" as const, content: "Delegate local reading." }];
    const goal = createAgentGoal(messages[0].content);
    const owner = agentRunStore.create({
      userId: 1, threadId: thread.id, goal, runtimeInput: { messages, workspaceRoot: root },
    });
    agentRunStore.update(owner.id, { status: "running" });
    const lease = startAgentRunControlLease(owner.id);
    const handle = await openPreparedDurableMain(
      { runId: owner.id, runControlLeaseId: lease.leaseId, userId: 1, threadId: thread.id, goal, messages, workspaceRoot: root },
      { storageRoot: path.join(root, "native"), maxTurns: 10, autoCompaction: enabled, child: true },
      {
        models, model: { provider, modelId: mainId }, childModel: { provider, modelId: "narrow" },
        sourceModel: { ...models.getModel(provider, mainId)!, api: "openai-completions", compat: undefined },
      },
      async () => ({ toolExposure: exposure(["read"], ["read"]) }),
    );
    try {
      const outcome = await handle.wait();
      expect(outcome.status).toBe("answered");
      const entries = outcome.accounting.perConversation;
      const main = entries.find(e => e.conversationId === handle.conversationId)!;
      const child = entries.find(e => e.conversationId !== handle.conversationId)!;
      expect(main.compactionEntries).toBe(0);
      expect(child.calls.filter(c => c.toolId === "read" && c.executed)).toHaveLength(6);
      expect(new Set(summarised)).toEqual(new Set(enabled ? ["narrow"] : []));
      expect(child.compactionEntries).toEqual(summarised.length);
    } finally {
      await handle.close();
      finishAgentRunControl(owner.id, lease.leaseId);
    }
  }, 15000);
});
