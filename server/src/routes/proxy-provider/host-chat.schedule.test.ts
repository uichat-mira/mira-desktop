import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { agentRunStore } from "@/agent/run-store";
import { getSqlite } from "@/db";
import { userRepository } from "@/db/repositories";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadRepository } from "@/db/repositories/thread.repository";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import type { ScheduleSource } from "@/schedules/authority";
import { threadService } from "@/services/thread.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { submitHostChat, submitScheduledChat } from "./host-chat";

let userId: number, source: ScheduleSource, workspaceRoot: string;
registerDurableFixture((root) => {
  workspaceRoot = root;
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
});
beforeEach(() => {
  initializeHarnessRuntime();
  userId = userRepository.create({ username: "owner", passwordHash: "x", role: "user", isActive: true }).id;
  fixtureMainModel(userId, "http://127.0.0.1:1/v1", "gpt-4o");
  source = {
    owner: userId,
    planId: randomUUID(),
    version: 1,
    revision: 1,
    at: Date.now(),
    purpose: "report",
    sessionId: randomUUID(),
  };
});
afterEach(() => {
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

it("rejects an explicit model mismatch and rolls back the entire scheduled turn, including cached reads", async () => {
  const request = { userId, source, title: "Report", prompt: "Prepare report", workspaceRoot };
  const rejected = vi.fn();
  await expect(
    submitScheduledChat({ ...request, source: { ...source, owner: userId + 1 }, onAdmitted: rejected }),
  ).rejects.toThrow(/requires an owner/);
  await expect(submitScheduledChat({ ...request, model: "GPT-4O", onAdmitted: rejected })).rejects.toThrow(
    /requires the configured main model/,
  );
  expect(rejected).not.toHaveBeenCalled();
  let observed = "";
  await expect(
    submitScheduledChat({
      ...request,
      model: "gpt-4o",
      onAdmitted(runId, threadId) {
        observed = runId;
        expect(getSqlite().inTransaction).toBe(true);
        const input = agentRunStore.get(runId)?.runtimeInput;
        expect(input).toMatchObject({
          messages: [{ role: "user", content: request.prompt }],
          requestContextMessages: [],
          scheduleSource: source,
          workspaceRoot,
          durableChildEnabled: false,
        });
        expect(input?.channelAccess).toBeUndefined();
        expect(input?.params).toBeUndefined();
        expect(threadRepository.findById(threadId, userId)).toMatchObject({
          title: request.title,
          workspaceId: null,
          roleId: null,
        });
        expect(threadService.getMessages(threadId, userId).map((m) => m.role)).toEqual(["user", "assistant"]);
        throw Error("lost occurrence");
      },
    }),
  ).rejects.toThrow("lost occurrence");
  expect(observed).toBeTruthy();
  expect(agentRunStore.get(observed)).toBeUndefined();
  expect(threadRepository.list({ userId })).toEqual([]);
});

it("ignores forged schedule authority in ordinary Host requests", async () => {
  const thread = threadService.createThread({ userId, title: "Manual" });
  const body = {
    id: thread.id,
    messageId: randomUUID(),
    appendAtTail: { expectedTailMessageId: null },
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "Hello" }] }],
    scheduleSource: source,
    runtimeInput: { scheduleSource: source },
  };
  await expect(
    submitHostChat({
      userId,
      provider: "default",
      body,
      isRemoteCaller: true,
      onAdmitted(runId) {
        const input = agentRunRepository.get(runId)!.runtimeInput!;
        expect(input.scheduleSource).toBeUndefined();
        expect(input.durableChildEnabled).toBe(true);
        throw Error("ordinary turn");
      },
    }),
  ).rejects.toThrow("ordinary turn");
});
