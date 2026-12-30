import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { DurablePublicFrame } from "@ui-chat-mira/core/durable-events";
import { languageModelProviders } from "@/language-models/repository";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { threadService } from "@/services/thread.service";
import { finishAgentRunControl, startAgentRunControlLease } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { agentRunStore } from "../run-store";
import { exposure, registerDurableFixture } from "./durable-test-fixture";
import { resolveDurableMainModel } from "./configured-model";
import { runPreparedDurableMain } from "./candidate";

const sent = vi.hoisted(() => [] as number[]);
vi.mock("@/services/model-network", async original => ({
  ...(await original<typeof import("@/services/model-network")>()),
  createProxyAwareFetch: () => async (_: unknown, init: RequestInit) => {
    const request = JSON.parse(String(init.body));
    sent.push(request.max_completion_tokens ?? request.max_tokens);
    const chunk = {
      id: "fixture", model: request.model, object: "chat.completion.chunk", created: 1,
      choices: [{ index: 0, delta: { role: "assistant", content: "partial" }, finish_reason: "length" }],
    };
    return new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  },
}));

let root: string;
registerDurableFixture(dir => {
  root = dir;
  sent.length = 0;
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", "synthetic-" + crypto.randomUUID());
});
afterEach(() => { vi.unstubAllEnvs(); });

async function run(contextWindow: number, maxTokens: number) {
  const connection = fixtureMainModel(1, "http://127.0.0.1:1/v1", "wire-only");
  const { name, endpoint, protocol, models } = connection;
  languageModelProviders.update(1, connection.id, {
    name, endpoint, protocol, models: models.map(m => ({ ...m, contextWindow, maxTokens })),
  });
  const binding = resolveDurableMainModel(1);
  const messages = [{ role: "user" as const, content: "z".repeat(15500) }];
  const thread = threadService.createThread({ userId: 1, title: "Window test" });
  const goal = createAgentGoal(messages[0].content);
  const run = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, workspaceRoot: root } });
  agentRunStore.update(run.id, { status: "running" });
  const lease = startAgentRunControlLease(run.id);
  const frames: DurablePublicFrame[] = [];
  try {
    const outcome = await runPreparedDurableMain(
      { runId: run.id, runControlLeaseId: lease.leaseId, userId: 1, threadId: thread.id, goal, messages, workspaceRoot: root },
      { storageRoot: path.join(root, "durable"), maxTurns: 8, onPublicEvent: frame => frames.push(frame) },
      binding, async () => ({ toolExposure: exposure([], []) }),
    );
    return { outcome, terminal: frames.find(frame => frame.kind === "terminal") };
  } finally {
    finishAgentRunControl(run.id, lease.leaseId);
  }
}

test("a formal request with no useful output space stops before transport with a safe explanation", async () => {
  const { outcome, terminal } = await run(8192, 2048);
  expect(sent).toHaveLength(0);
  expect(outcome.status).toBe("blocked");
  expect(outcome.blockedReason).toContain("回答空间");
  expect(outcome.blockedReason).not.toContain("zzzz");
  expect(terminal).toMatchObject({ item: { status: "blocked", effectsUncertain: false } });
}, 15000);

test("a partial formal answer reports its actual reduced limit, not the model ceiling", async () => {
  const { outcome, terminal } = await run(16384, 8192);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toBeGreaterThan(0);
  expect(sent[0]).toBeLessThan(8192);
  expect(outcome.reason).toBe("output_limit");
  expect(terminal).toMatchObject({ item: { reason: "output_limit", outputLimit: sent[0],
    contextReceipt: { window: 16384, wire: sent[0], modelMax: 8192, reduction: "window" } } });
}, 15000);
