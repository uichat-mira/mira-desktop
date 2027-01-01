import "@/db";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import {
  belongsToForgeChat,
  forgeScope,
  FORGE_CLI,
  FORGE_INSPECT,
} from "@ui-chat-mira/core";
import { registerTool } from "@/harness/registry";
import { ForgeRuntime } from "@/forge/runtime/runtime";
import { dispatchForge, inspectForge } from "@/forge/chat";
import * as services from "@/forge/routes/service";
import {
  forgeAllowed,
  forgeCliTool,
  forgeInspectTool,
} from "@/tools/native/forge.tool";
import * as local from "@/services/chujie-observation.service";
import { threadService } from "@/services/thread.service";
import { finishAgentRunControl } from "../run-control";
import { projectDurableExposure } from "./capability-projection";
import {
  registerDurableFixture,
  call,
  turn,
  task,
} from "./durable-test-fixture";

let root: string, runtime: ForgeRuntime, service: services.ForgeRouteService;
const fixture = registerDurableFixture((dir) => {
  root = dir;
});
const brief = {
  adapter: "codex" as const,
  message: "Check the two endings",
};
beforeEach(async () => {
  registerTool(forgeInspectTool);
  registerTool(forgeCliTool);
  // Keep real Pi, Harness, Forge state, process spawning and JSONL parsing.
  // Only the model, local login and external provider are test boundaries.
  const created = vi.spyOn(threadService, "createThread");
  vi.spyOn(local, "currentLocalChatSession").mockImplementation(() => {
    const threadId = created.mock.results[0]?.value?.id;
    return threadId
      ? { userId: 1, threadId, profileId: "test-profile" }
      : undefined;
  });
  const program = path.join(root, "test-provider.cjs");
  fs.writeFileSync(
    program,
    `
 const fs=require('node:fs');
 const args=process.argv.slice(2);
 fs.appendFileSync(require("node:path").join(__dirname,"calls.jsonl"),JSON.stringify(args)+"\\n");
 console.log(JSON.stringify({type:"thread.started",thread_id:"local-session"}));
 console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:args.includes("resume")?"second-receipt":"first-receipt"}}));`,
  );
  vi.stubEnv("MIRA_FORGE_CODEX_BIN", process.execPath);
  vi.stubEnv("MIRA_FORGE_CODEX_PREFIX_ARGS", JSON.stringify([program]));
  runtime = new ForgeRuntime({ stateFile: path.join(root, "state.json") });
  await runtime.initialize();
  service = await services.createForgeRouteService(runtime);
  vi.spyOn(services, "getDefaultForgeRouteService").mockResolvedValue(service);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await runtime.shutdown();
});
const ids = [FORGE_INSPECT, FORGE_CLI];
test("Main discovers and calls a local CLI once after approval, then receives the recorded reply", async () => {
  const f = await fixture(
    projectDurableExposure(ids, []),
    [
      turn(
        call("find", "tool_search", { query: "forge_inspect forge_cli codex" }),
      ),
      turn(call("inspect", FORGE_INSPECT, {})),
      turn(call("ask", FORGE_CLI, brief)),
      fauxAssistantMessage("Reviewed."),
    ],
    [],
    "start",
  );
  try {
    await vi.waitFor(
      async () => {
        const [pending] = await f.handle.pending();
        expect(pending?.identity.toolId).toBe(FORGE_CLI);
      },
      { timeout: 4000 },
    );
    expect(await service.mainThread.listThreads()).toEqual([]);
    const [approval] = await f.handle.pending();
    expect(await f.handle.decide(1, approval.identity, true)).toBe("delivered");
    const result = await f.handle.wait();
    const receipts = result.entries
      .flatMap((e) => e.model ?? [])
      .filter((m) => m.role === "toolResult");
    expect(
      JSON.stringify(
        receipts.find((r) => r.toolName === FORGE_INSPECT)?.content,
      ),
    ).toContain("opencode");
    expect(
      JSON.stringify(receipts.find((r) => r.toolName === FORGE_CLI)?.content),
    ).toContain("first-receipt");
    const [thread] = await service.mainThread.listThreads();
    expect(belongsToForgeChat(forgeScope(1, f.owner.threadId), thread.id)).toBe(
      true,
    );
    const args = fs
      .readFileSync(path.join(root, "calls.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(args).toHaveLength(1);
    expect(args[0]).toContain("read-only");
    expect(thread.projectId).toBeNull();
    expect(await service.listProjects()).toEqual([]);
    expect(args[0]).toContain(brief.message);
    expect(args[0]).not.toContain("PRIVATE-PARENT-HISTORY");
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
}, 12000);

test("follow-ups retain the external thread and another chat cannot read or continue it", async () => {
  const owner = { userId: 1, threadId: "a", check: () => {} };
  const { threadId } = JSON.parse(await dispatchForge(service, owner, brief));
  const next = { ...brief, threadId, message: "One more detail" };
  const other = { ...owner, threadId: "ab" };
  await expect(dispatchForge(service, other, next)).rejects.toThrow("outside");
  await expect(inspectForge(service, other, { threadId })).rejects.toThrow(
    "outside",
  );
  await expect(
    dispatchForge(service, owner, { ...next, adapter: "opencode" }),
  ).rejects.toThrow("does not match");
  expect(JSON.parse(await dispatchForge(service, owner, next)).reply).toBe(
    "second-receipt",
  );
  expect(
    JSON.parse(await inspectForge(service, owner, { threadId })).reply,
  ).toBe("second-receipt");
  expect(await service.mainThread.listThreads()).toHaveLength(1);
  expect(
    fs.readFileSync(path.join(root, "calls.jsonl"), "utf8").trim().split("\n"),
  ).toHaveLength(2);
});

test("native children cannot launch another agent even when Main has Forge", async () => {
  const f = await fixture(
    projectDurableExposure(ids, ids),
    [
      turn(call("delegate", "delegate_task", task)),
      fauxAssistantMessage("Done."),
    ],
    [
      turn(call("forbidden", FORGE_CLI, brief)),
      fauxAssistantMessage("No access."),
    ],
    "start",
    undefined,
    undefined,
    undefined,
    false,
    undefined,
    "high",
  );
  try {
    const result = await f.handle.wait();
    expect(result.status).toBe("answered");
    expect(f.modelCalls()).toBeGreaterThanOrEqual(3);
    expect(await service.mainThread.listThreads()).toEqual([]);
    expect(forgeAllowed({ userId: 1, threadId: f.owner.threadId })).toBe(true);
    expect(forgeAllowed({ userId: 2, threadId: f.owner.threadId })).toBe(false);
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
});

test("refusing the native approval creates no Forge session and starts no process", async () => {
  const f = await fixture(
    projectDurableExposure(ids, ids),
    [
      turn(call("request", FORGE_CLI, brief)),
      fauxAssistantMessage("Not dispatched."),
    ],
    [],
    "start",
  );
  try {
    await vi.waitFor(
      async () =>
        expect((await f.handle.pending())[0]?.identity.toolId).toBe(FORGE_CLI),
      { timeout: 4000 },
    );
    const [approval] = await f.handle.pending();
    expect(await f.handle.decide(1, approval.identity, false)).toBe(
      "delivered",
    );
    await f.handle.wait();
    expect(await service.mainThread.listThreads()).toEqual([]);
    expect(fs.existsSync(path.join(root, "calls.jsonl"))).toBe(false);
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
}, 12000);

test("expired authority and oversized briefs cannot start a CLI turn", async () => {
  const owner = { userId: 1, threadId: "chat", check: () => {} };
  await expect(
    dispatchForge(
      service,
      {
        ...owner,
        check: () => {
          throw Error("expired");
        },
      },
      brief,
    ),
  ).rejects.toThrow("expired");
  await expect(
    dispatchForge(service, owner, { ...brief, message: "x".repeat(16385) }),
  ).rejects.toThrow("16384");
  expect(await service.mainThread.listThreads()).toEqual([]);
});

test("the team invite route sends only selected text, never project context or another user's chat", async () => {
  const { default: Fastify } = await import("fastify");
  const { default: routes } = await import("@/forge/routes");
  const app = Fastify();
  let account = 1;
  app.addHook("onRequest", async (request) => {
    request.authUser = { id: account, username: "reader", role: "user" };
  });
  await app.register(routes, { getService: async () => service });
  try {
    const thread = threadService.createThread({ userId: 1, title: "Reading" });
    for (const [id, content] of [
      ["a", "selected source"],
      ["b", "excluded source"],
    ]) {
      threadService.createMessage(thread.id, 1, {
        id,
        role: "user",
        content,
        parts: [{ type: "text", text: content }],
      });
    }
    const url = "/forge/chat/" + thread.id + "/messages";
    const payload = { ...brief, mode: "selected", sourceIds: ["a"] };
    const response = await app.inject({ method: "POST", url, payload });
    expect(response.statusCode, response.body).toBe(200);
    const [record] = await service.mainThread.listThreads();
    expect(record).toMatchObject({ projectId: null, chatMode: "selected" });
    const args = fs.readFileSync(path.join(root, "calls.jsonl"), "utf8");
    expect(args).toContain("selected source");
    expect(args).not.toContain("excluded source");
    expect(args).not.toContain("project main/dispatch thread");
    const res = await app.inject({
      method: "POST",
      url,
      payload: { ...payload, mode: "blind", threadId: record.id },
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const roster = "/forge/chat/" + thread.id + "/threads";
    const detail = roster + "/" + encodeURIComponent(record.id);
    expect((await app.inject({ method: "GET", url: roster })).body).toContain(
      record.id,
    );
    expect((await app.inject({ method: "GET", url: detail })).body).toContain(
      "selected source",
    );
    account = 2;
    for (const url of [roster, detail]) {
      expect(
        (await app.inject({ method: "GET", url })).statusCode,
      ).toBeGreaterThanOrEqual(400);
    }
    expect(
      (await app.inject({ method: "POST", url, payload })).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(
      (await app.inject({ method: "GET", url: "/forge/threads" })).body,
    ).not.toContain(record.id);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/forge/threads/" + encodeURIComponent(record.id),
        })
      ).statusCode,
    ).toBeGreaterThanOrEqual(400);
    expect(fs.readFileSync(path.join(root, "calls.jsonl"), "utf8")).toBe(args);
  } finally {
    await app.close();
  }
});

test("a text-only Child opinion can be returned without fabricated tool evidence", async () => {
  const f = await fixture(
    projectDurableExposure(ids, ids),
    [
      turn(
        call("read", "delegate_task", {
          goal: "Review this sentence",
          acceptanceCriteria: ["Give a reason"],
          mode: "blind",
        }),
      ),
      fauxAssistantMessage("Complete."),
    ],
    [fauxAssistantMessage("Keep the ending.")],
    "start",
  );
  try {
    const result = await f.handle.wait();
    const receipt = result.entries
      .flatMap((e) => e.model ?? [])
      .find((m) => m.role === "toolResult" && m.toolName === "delegate_task");
    expect(receipt).toMatchObject({
      isError: false,
      details: { kind: "opinion", status: "returned", evidence: [] },
    });
    expect(JSON.stringify(receipt?.content)).toContain("Keep the ending.");
  } finally {
    await f.handle.close();
    finishAgentRunControl(f.owner.id, f.lease.leaseId);
  }
});

test("a complete conversation and an independent reading use different sessions and different source sets", async () => {
  const { id: threadId } = threadService.createThread({
    userId: 1,
    title: "Source selection",
  });
  const owner = { userId: 1, threadId, check: () => {} };
  for (const role of ["user", "assistant"] as const) {
    const content = role === "user" ? "Original text" : "Earlier opinion";
    threadService.createMessage(threadId, 1, {
      id: role,
      role,
      content,
      parts: [{ type: "text", text: content }],
    });
  }
  const full = JSON.parse(
    await dispatchForge(service, owner, { ...brief, mode: "conversation" }),
  );
  const blind = JSON.parse(
    await dispatchForge(service, owner, {
      ...brief,
      mode: "blind",
      sourceIds: ["user"],
    }),
  );
  expect(full.threadId).not.toBe(blind.threadId);
  const [first, second] = fs
    .readFileSync(path.join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n");
  expect(first).toContain("Original text");
  expect(first).toContain("Earlier opinion");
  expect(second).toContain("Original text");
  expect(second).not.toContain("Earlier opinion");
  expect(second).not.toContain("resume");
  await expect(
    dispatchForge(service, owner, {
      ...brief,
      mode: "blind",
      sourceIds: ["assistant"],
    }),
  ).rejects.toThrow("ineligible");
  expect(await service.mainThread.listThreads()).toHaveLength(2);
});
