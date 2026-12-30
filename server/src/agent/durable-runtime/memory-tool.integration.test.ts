import { randomUUID } from "node:crypto";
import { replaceContextPreferences } from "@/db/repositories/context-preferences";
import { utilityModel } from "@/language-models/utility-model";
import { finishPreference, recoverPreferences } from "./preference-task";
import { cancelDurableChat, durableChatStorageRoot } from "./chat-transport";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "./durable-test-fixture";
import { getSqlite, userRepository } from "@/db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { resolveHarnessToolExposure } from "@/harness/exposure-core";
import {
  bindThread,
  initializeChannelTables,
  privateMemoryAudience,
} from "@/integrations/pi-channel/bindings";
import { handleMemoryAction, locate } from "@/memory/chat-action";
import { issuePreferenceGrant } from "@/memory/preference-candidate";
import { assertModelSend } from "@/language-models/request-guard";
import { FileMemoryRepository } from "@/memory/file-memory.repository";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { withMemoryDatabase } from "@/memory/memory-versions";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { threadService } from "@/services/thread.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { agentRunStore } from "../run-store";
import { safeCall } from "./public-events";

let service: MemoryService;
let userId: number;
let root: string;
let endpoint: string;
const preference = "我喜欢周报先给结论";
const request = "记住，" + preference;
const remember = { action: "remember", kind: "preference", content: preference };
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));

// The network peer supplies deterministic OpenAI SSE, including tool_search.
// Everything between submitHostChat and the wire is the real Pi Host.
const calls: { names: string[]; body: string }[] = [];
let action: Record<string, unknown> | undefined;
let termination: "failed" | "cancelled" | "filtered" | undefined;
let beforeCall: (() => Promise<unknown>) | undefined;
const model = http.createServer(async (req, res) => {
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) body += chunk;
  const names =
    JSON.parse(body).tools?.map((t: { function: { name: string } }) => t.function.name) ?? [];
  calls.push({ names, body });
  if (termination === "failed") {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({error:{message:"invalid input"}}));
    return;
  }
  const packet = (delta: object, finish_reason: string | null) =>
    "data: " +
    JSON.stringify({
      id: "memory-fixture",
      object: "chat.completion.chunk",
      created: 1,
      model: "gpt-4o",
      choices: [{ index: 0, delta, finish_reason }],
    }) +
    "\n\n";
  if (calls.length === 2) await beforeCall?.();
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const tool = action?.query && !action.action ? "session_search" : "memory";
  const name = calls.length === 1 ? "tool_search" : tool;
  const invoke = action && calls.length <= 2;
  const delta = invoke
    ? {
        tool_calls: [
          {
            index: 0,
            id: "call-" + calls.length,
            type: "function",
            function: {
              name,
              arguments: JSON.stringify(calls.length === 1 ? { query: tool } : action),
            },
          },
        ],
      }
    : { content: "Synthetic reply." };
  res.end(
    packet({ role: "assistant", ...delta }, null) +
      packet({}, invoke ? "tool_calls" : termination === "filtered" ? "content_filter" : "stop") +
      "data: [DONE]\n\n",
  );
});

beforeAll(async () => {
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  endpoint = "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
});
afterAll(async () => {
  model.closeAllConnections();
  await new Promise<void>((resolve) => model.close(() => resolve()));
});

function reopen(legacy = false) {
  service = new MemoryService(
    legacy ? new FileMemoryRepository(root) : new VersionedMemoryRepository(root),
    {
      async propose() {
        throw Error("No background model expected");
      },
    },
    new FileMemoryTurnLedger(root),
    privateMemoryAudience,
  );
}

registerDurableFixture((directory) => {
  root = path.join(directory, "memory");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", directory);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", directory);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
  reopen();
});
beforeEach(() => {
  initializeChannelTables();
  initializeHarnessRuntime();
  userId = userRepository.create({
    username: "local",
    passwordHash: "x",
    role: "user",
    isActive: true,
  }).id;
  fixtureMainModel(userId, endpoint, "gpt-4o");
});
afterEach(() => {
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

type Activity = {
  kind: string;
  toolId?: string;
  taskId: number;
  callId: string;
  status: string;
};
async function send(
  text: string,
  args?: Record<string, unknown>,
  options: {
    audience?: "guest" | "group" | "owner";
    temporary?: boolean;
    stop?: typeof termination;
    duringCall?: () => Promise<unknown>;
    onAdmitted?: (runId: string) => void;
    resend?: { threadId: string; messageId: string };
  } = {},
) {
  calls.length = 0;
  action = args;
  termination = options.stop;
  beforeCall = options.duringCall;
  const threadId = options.resend?.threadId ??
    threadService.createThread({ userId, title: "Memory fixture" }).id;
  const channelBinding =
    options.audience &&
    bindThread(userId, {
      channel: "wecom",
      instanceId: "fixture",
      threadId,
      senderId: "peer",
      chatId: "peer",
      kind: options.audience === "group" ? "group" : "direct",
      asOwner: options.audience === "owner",
    });
  const body = {
    id: threadId,
    clientRequestId: randomUUID(),
    messages: [{ id: options.resend?.messageId, role: "user" as const, parts: [{ type: "text" as const, text }] }],
  };
  const { run, stream, settled } = await submitHostChat({
    userId,
    provider: "default",
    isRemoteCaller: false,
    body,
    channelBinding,
    temporary: options.temporary,
    onAdmitted: options.onAdmitted,
  });
  stream.destroy();
  if (termination === "cancelled") await cancelDurableChat(run,userId);
  await settled;
  expect(run.runtimeInput?.messages.at(-1)?.content).toBe(text);
  expect(threadService.getMessageById(run.assistantParentId!, userId)?.content).toBe(text);
  const assistant = threadService.getMessageById(run.assistantMessageId!, userId)!;
  const activity = assistant.parts
    .flatMap((part) =>
      part.type === "data" && part.name === "durable-activity" ? [part.value as Activity] : [],
    )
    .find((item) => item.kind === "tool" && item.toolId === "memory");
  return { run, activity };
}

const waitForLearning = (id: string) => finishPreference(id, durableChatStorageRoot());
function grantFor(runId: string) {
  return getSqlite().prepare<[string], { grant: string | null }>(
    "SELECT preference_grant AS grant FROM agent_runs WHERE id=?",
  ).get(runId)!.grant;
}

it("keeps personal and mixed requests out of both memory paths at host admission", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    await service.setAutoRemember(userId, true);
    for (const text of [
      "以后只有希尔薇叫我小船",
      "以后只在希尔薇这里叫我小船",
      "以后叫我小船",
      "这次叫我小船",
      "以后叫我小船，周报先给结论",
      "以后你管我叫小舟",
      "以后所有人格都叫我小舟",
      "以后你管我叫小舟，简报先给结论",
      "From now on you can refer to me by my initials",
    ]) {
      let grant: string | null | undefined;
      const { run, activity } = await send(text, { action: "remember", content: text }, {
        onAdmitted(id) { grant = grantFor(id); },
      });
      await waitForLearning(run.id);
      expect(grant, text).toBeNull();
      expect(activity?.status).toBe("completed");
      expect(calls[2].body).not.toContain("已记住。");
      expect(service.projectionState(userId).current).toEqual([]);
    }
    expect(generate).not.toHaveBeenCalled();
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("does not issue new permission for a regenerated answer but admits an owner edit", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    const original = await send(preference);
    const resend = { threadId: original.run.threadId, messageId: original.run.assistantParentId! };
    await service.setAutoRemember(userId, true);
    let grant: string | null | undefined;
    const options = { resend, onAdmitted(id: string) { grant = grantFor(id); } };
    const replay = await send(preference, undefined, options);
    await waitForLearning(replay.run.id);
    expect(grant).toBeNull();
    expect(generate).not.toHaveBeenCalled();
    const unscoped = await send("以后文档使用衬线字体", undefined, options);
    await waitForLearning(unscoped.run.id);
    expect(grant).toBeNull();
    expect(generate).not.toHaveBeenCalled();
    const text = "我偏好文档使用衬线字体";
    const edited = await send(text, undefined, options);
    await waitForLearning(edited.run.id);
    expect(grant).toBeTruthy();
    expect(generate).toHaveBeenCalledOnce();
    expect(service.projectionState(userId).current.map(r => r.content)).toEqual([text]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("keeps personal instructions out of writes with learning off and subsequent recall", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    const text = "以后只有希尔薇叫我小船";
    const { run } = await send(text, { action: "remember", content: text });
    expect(calls[2].body).toContain("尚未保存");
    await service.setAutoRemember(userId, true);
    const query = await send("我提过什么称呼？", { query: "希尔薇" });
    expect(calls[2].body).toContain(run.assistantParentId);
    expect(calls[2].body).toContain(text);
    expect(grantFor(query.run.id)).toBeNull();
    await send("继续刚才的讨论", { action: "remember", content: text });
    expect(calls[2].body).toContain("未更改长期记忆");
    expect(generate).not.toHaveBeenCalled();
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("delivers a shared preference once, via either explicit memory or the auxiliary model", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    await service.setAutoRemember(userId, true);
    let initialGrant: string | null | undefined;
    const { run } = await send(request, remember, {
      onAdmitted(id) { initialGrant = grantFor(id); },
    });
    await waitForLearning(run.id);
    expect(initialGrant).toBeNull();
    expect(calls[2].body).toContain("已记住");
    expect(generate).not.toHaveBeenCalled();
    expect(service.projectionState(userId).current).toHaveLength(1);
    const other = "我偏好文档使用衬线字体";
    let grant: string | null | undefined;
    const learned = await send(other, undefined, {
      onAdmitted(id) { grant = grantFor(id); },
    });
    await waitForLearning(learned.run.id);
    expect(grant).toBeTruthy();
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][1].at(-1)).toEqual({
      role: "user", content: JSON.stringify({ statement: other }),
    });
    expect(service.projectionState(userId).current.map(r => r.content).sort()).toEqual(
      [preference, other].sort(),
    );
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("keeps a learning grant separate from an unrequested explicit write", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    await service.setAutoRemember(userId, true);
    let grant: string | null | undefined;
    const { run } = await send(preference, remember, {
      onAdmitted(id) { grant = grantFor(id); },
    });
    expect(grant).toBeTruthy();
    expect(calls[2].body).toContain("未更改长期记忆");
    await waitForLearning(run.id);
    expect(generate).not.toHaveBeenCalled();
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("rechecks pre-upgrade and mismatched grants at Pi recovery before a single model send", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    // Simulate a shutdown after completion but before creating the Pi task.
    const original = await send(preference);
    const mixed = await send("以后叫我小船，周报先给结论");
    const edited = await send("以后文档使用衬线字体");
    await service.setAutoRemember(userId, true);
    const epoch = service.accessState(userId).learningEpoch!;
    const pending = getSqlite().prepare("UPDATE agent_runs SET preference_grant=? WHERE id=?");
    pending.run(epoch, original.run.id);
    pending.run(issuePreferenceGrant(epoch, mixed.run.assistantParentId!, preference)!.grant, mixed.run.id);
    pending.run(issuePreferenceGrant(epoch, edited.run.assistantParentId!, preference)!.grant, edited.run.id);
    agentRunStore.clear();
    reopen();
    await recoverPreferences(durableChatStorageRoot());
    for (const { run } of [original, mixed, edited]) expect(grantFor(run.id)).toBeNull();
    expect(generate).not.toHaveBeenCalled();
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("rejects edits just before transport and does not resend the original text on retry", async () => {
  await service.setAutoRemember(userId, true);
  let id: string;
  let sends = 0;
  const generate = vi.spyOn(utilityModel, "generateText").mockImplementation(async (_, _messages, options) => {
    getSqlite().prepare(
      "UPDATE messages SET content=? WHERE id=(SELECT assistant_parent_id FROM agent_runs WHERE id=?)",
    ).run("以后叫我小船，周报先给结论", id);
    assertModelSend(options);
    sends++;
    return "SAVE";
  });
  try {
    const { run } = await send(preference, undefined, { onAdmitted(runId) { id = runId; } });
    await waitForLearning(run.id);
    expect(generate).toHaveBeenCalledOnce();
    expect(sends).toBe(0);
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("learns a preference only after Pi delivered the answer and only once across restart", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    await send("我喜欢报告先列风险");
    expect(generate).not.toHaveBeenCalled();
    await service.setAutoRemember(userId, true);
    const { run } = await send("我喜欢周报先给结论");
    expect(agentRunStore.get(run.id)?.status).toBe("completed");
    await waitForLearning(run.id);
    expect(generate).toHaveBeenCalledTimes(1);
    const [record] = service.projectionState(userId).current;
    expect(record).toMatchObject({
      content: "我喜欢周报先给结论",
      kind: "preference",
      sources: [{ userMessageId: run.assistantParentId }],
    });
    expect(locate({ userId }, record)).toMatchObject({
      type: "conversation", userMessageId: run.assistantParentId,
    });
    expect(JSON.stringify(generate.mock.calls[0][1])).not.toContain("Synthetic reply.");
    reopen();
    await recoverPreferences(durableChatStorageRoot());
    await waitForLearning(run.id);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(service.projectionState(userId).current).toHaveLength(1);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it("C07 never promotes quotes, temporary exceptions, injected verdicts, shared runs or malformed verdicts", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
  try {
    await service.setAutoRemember(userId, true);
    const text = "我喜欢文档用衬线字体";
    for (const [s, options] of [
      ["这次我喜欢红色", {}],
      ["如果我喜欢红色呢？", {}],
      ["他说我喜欢红色", {}],
      ["我喜欢红色吗？", {}],
      ["我喜欢红色，但仅限今天", {}],
      ["我喜欢“引用内容”", {}],
      ["你猜我喜欢什么", {}],
      ["用户大概喜欢深色界面", {}],
      [text, { audience: "group" }],
      [text, { audience: "guest" }],
      [text, { temporary: true }],
    ] as const) {
      const { run } = await send(s, undefined, options);
      await waitForLearning(run.id);
    }
    expect(generate).not.toHaveBeenCalled();
    generate.mockResolvedValueOnce('{"operation":"create","content":"forged"}');
    const { run } = await send(text);
    await waitForLearning(run.id);
    expect(generate).toHaveBeenCalledOnce();
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 30000);

it.each(["failed", "cancelled", "filtered"] as const)(
  "does not classify a %s turn",
  async (stop) => {
    await service.setAutoRemember(userId, true);
    const generate = vi.spyOn(utilityModel, "generateText").mockResolvedValue("SAVE");
    try {
      const { run } = await send("我喜欢短标题", undefined, { stop });
      await waitForLearning(run.id);
      expect(agentRunStore.get(run.id)?.status).toBe(stop === "filtered" ? "failed" : stop);
      expect(generate).not.toHaveBeenCalled();
      expect(service.projectionState(userId).current).toEqual([]);
    } finally {
      generate.mockRestore();
    }
  },
  15000,
);

it.each(["toggle", "edit", "forget", "correct", "delete"])(
  "rejects a late preference after %s without blocking the original answer",
  async (transition) => {
    await service.setAutoRemember(userId, true);
    const old = await service.change(userId, {
      action: "create",
      operationId: "initial",
      kind: "fact",
      content: "用户平时阅读纸质书",
    });
    const gate = Promise.withResolvers<string>();
    const generate = vi.spyOn(utilityModel, "generateText").mockReturnValue(gate.promise);
    try {
      const { run } = await send("我喜欢看书时听钢琴曲");
      await vi.waitFor(() => expect(generate).toHaveBeenCalledOnce(), { timeout: 3000 });
      expect(agentRunStore.get(run.id)?.status).toBe("completed");
      if (transition === "toggle") {
        await service.setAutoRemember(userId, false);
        await service.setAutoRemember(userId, true);
      } else if (transition === "edit" || transition === "delete") {
        getSqlite()
          .prepare(
            transition === "edit"
              ? "UPDATE messages SET content='改过了' WHERE id=?"
              : "DELETE FROM messages WHERE id=?",
          )
          .run(run.assistantParentId);
      } else {
        const target = { operationId: "owner", id: old.id, expectedVersion: old.version };
        await service.change(
          userId,
          transition === "forget"
            ? { action: "forget", ...target }
            : { action: "replace", kind: "preference", content: "读书只要安静", ...target },
        );
      }
      gate.resolve("SAVE");
      await waitForLearning(run.id);
      expect(service.projectionState(userId).current.map((r) => r.content)).not.toContain(
        "我喜欢看书时听钢琴曲",
      );
      expect(generate).toHaveBeenCalledOnce();
    } finally {
      gate.resolve("SKIP");
      generate.mockRestore();
    }
  },
  15000,
);

it("bounds retry spend, never resurrects an old preference and leaves an answered run successful", async () => {
  await service.setAutoRemember(userId, true);
  const generate = vi
    .spyOn(utilityModel, "generateText")
    .mockRejectedValueOnce(Error("temporary"))
    .mockResolvedValue("SAVE");
  try {
    const text = "我喜欢户外拍摄用自然光";
    const { run } = await send(text);
    await Promise.all([waitForLearning(run.id), waitForLearning(run.id)]);
    expect(generate).toHaveBeenCalledTimes(2);
    const [item] = service.projectionState(userId).current;
    expect(item?.content).toBe(text);
    await service.change(userId, {
      action: "forget",
      operationId: "forget",
      id: item.id,
      expectedVersion: item.version!,
    });
    await waitForLearning((await send(text)).run.id);
    expect(service.projectionState(userId).current).toEqual([]);
    expect(generate).toHaveBeenCalledTimes(2);
    generate.mockRejectedValue(Error("offline"));
    const failed = await send("我偏好报告先展示摘要");
    await waitForLearning(failed.run.id);
    expect(generate).toHaveBeenCalledTimes(4);
    expect(agentRunStore.get(failed.run.id)?.status).toBe("completed");
    expect(service.projectionState(userId).current).toEqual([]);
  } finally {
    generate.mockRestore();
  }
}, 20000);

it.each([false,true])("keeps temporary history private across reopen with learning=%s", async auto=>{
  const normal=threadService.createThread({userId,title:"regular"});
  const temp=threadService.createThread({userId,temporary:true});
  expect(temp.temporary).toBe(true);
  await service.change(userId,{action:"create",operationId:"base",kind:"preference",content:"PRIVATE-ORDINARY-763"});
  await service.setAutoRemember(userId,auto);
  const turn=async(id:string, text:string)=>{
    calls.length=0; action=undefined;beforeCall=undefined;
    const tail=threadService.getMessages(id,userId).at(-1)?.id??null;
    const {run,stream,settled}=await submitHostChat({userId,provider:"default",isRemoteCaller:false,
      body:{id,clientRequestId:randomUUID(),messageId:randomUUID(),appendAtTail:{expectedTailMessageId:tail},
        messages:[{role:"user",parts:[{type:"text",text}]}]}});
    stream.destroy();await settled;
    expect(calls).toHaveLength(1);
    return {request:calls[0].body,run};
  };
  const original=await turn(normal.id,"ORDINARY-HISTORY-763");
  expect(original.request).toContain("PRIVATE-ORDINARY-763");
  const first=await turn(temp.id,"记住，TEMP-SECRET-763");
  expect(first.run.runtimeInput?.memoryScope).toMatchObject({temporary:true});
  expect(first.run.runtimeInput?.localScheduleAuthor).toBeUndefined();
  expect(first.request).not.toMatch(/ORDINARY-|Personal memory:|schedule_proposal/);
  reopen();
  expect(threadService.getThreadSummaryById(temp.id,userId)?.temporary).toBe(true);
  expect(threadService.getThreadSummaryById(temp.id,userId+1)).toBeNull();
  expect(threadService.listThreads({userId}).map(t=>t.id)).toEqual([normal.id]);
  expect(await threadService.generateContextSummary(temp.id,userId)).toBeNull();
  const second=await turn(temp.id,"刚才说了什么？");
  expect(second.request).toContain("TEMP-SECRET-763");
  expect(second.request).not.toMatch(/ORDINARY-|Personal memory:/);
  expect(agentRunStore.get(first.run.id)?.runtimeInput?.memoryScope?.temporary).toBe(true);
  const resumed=await turn(normal.id,"继续原来的工作");
  expect(resumed.request).toContain("ORDINARY-HISTORY-763");
  expect(resumed.request).not.toContain("TEMP-SECRET-763");
  expect((await service.getOverview(userId)).records.map(r=>r.content)).toEqual(["PRIVATE-ORDINARY-763"]);
  expect(service.accessState(userId)).toMatchObject({enabled:true,autoRemember:auto});
},60000);

it("projects private search evidence only at owner model dispatch", async () => {
  const origin=await send("晴岚会议定在竹园北楼");
  const {run}=await send("晴岚会议在哪？",{query:"晴岚会议"});
  expect(calls[1].names).toContain("session_search");
  expect(calls[2].body).toContain("竹园北楼");
  expect(calls[2].body).toContain(origin.run.assistantParentId);
  expect(calls[2].body).not.toContain("mira-search:");
  expect(JSON.stringify(run)).not.toContain("竹园北楼");
  await send("晴岚会议在哪？",{query:"晴岚会议"},{audience:"guest"});
  expect(calls.every(c=>!c.body.includes("竹园北楼") && !c.names.includes("session_search"))).toBe(true);
}, 30000);

async function invoke(text: string, args: Record<string, unknown>, audience?: "owner") {
  const { run, activity } = await send(text, args, { audience });
  expect(calls[0].body).toContain("Personal memory:");
  expect(calls[0].names).not.toContain("memory");
  expect(calls[1].names).toContain("memory");
  expect(calls).toHaveLength(3);
  expect(activity).toMatchObject({ status: "completed", callId: safeCall("call-2") });
  expect(activity).not.toHaveProperty("token");
  expect(activity).not.toHaveProperty("arguments");
  expect(JSON.stringify(activity)).not.toContain(text);
  return {
    threadId: run.threadId,
    runId: run.id,
    taskId: activity!.taskId,
    callId: activity!.callId,
  };
}

it("keeps the weekly preference across a one-off, 64 unrelated facts and a fresh Pi thread", async () => {
  const generate = vi.spyOn(utilityModel, "generateText").mockRejectedValue(Error("offline"));
  try {
    await invoke(request, remember);
    await send("这次周报先写过程，最后给结论");
    expect(service.accessState(userId).autoRemember).toBe(false);
    for (let i = 0; i < 64; i++) {
      await service.change(userId, {
        action: "create",
        operationId: "note-" + i,
        kind: "fact",
        content: "展位记录第 " + i + " 号",
      });
    }
    agentRunStore.clear();
    reopen();
    await send("帮忙写本周的周报");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toContain("周报先给结论");
    expect(calls[0].body).not.toContain("先写过程");
    expect(generate).not.toHaveBeenCalled();
  } finally {
    generate.mockRestore();
  }
}, 15000);

it("binds remembered preferences to the original reply, reopens across runs and undoes once", async () => {
  const target = await invoke(request, remember);
  expect(service.buildContextSync(userId).content).toContain("周报先给结论");
  const done = await handleMemoryAction(userId, "open", { target });
  expect(done.state).toBe("done");
  expect(done.token).toBeTruthy();
  expect(calls[2].body).not.toContain(done.token!);
  agentRunStore.evictCachedRun(target.runId);
  reopen();
  expect((await handleMemoryAction(userId, "open", { target })).state).toBe("done");
  await send("帮忙写本周的周报");
  expect(calls).toHaveLength(1);
  expect(calls[0].body).toContain("周报先给结论");
  const undo = await handleMemoryAction(userId, "undo", { target, token: done.token });
  expect(undo.state).toBe("undone");
  expect(service.buildContextSync(userId).recordCount).toBe(0);
}, 30000);

it("updates the unique limit, previews without deleting, and respects cancellation and explicit confirmation", async () => {
  const rule = "澄灯每分钟 23 次",
    signature = "澄灯每次请求都要签名";
  for (const [operationId, content] of [
    ["quota", rule],
    ["sign", signature],
  ]) {
    await service.change(userId, {
      operationId,
      action: "create",
      kind: "constraint",
      content,
    });
  }
  const target = await invoke("澄灯每分钟改成 31 次", {
    action: "correct",
    query: "澄灯每分钟",
    content: "澄灯每分钟 31 次",
    kind: "constraint",
  });
  const correction = await handleMemoryAction(userId, "open", { target });
  expect(correction).toMatchObject({
    state: "scope", action: "correct", previousContent: rule, content: "澄灯每分钟 31 次",
  });
  expect(calls[2].body).not.toContain(correction.token!);
  expect(service.buildContextSync(userId).content).toContain(rule);
  expect((await handleMemoryAction(userId, "apply", { target, token: correction.token })).state).toBe("done");
  expect(service.buildContextSync(userId).content).toMatch(/31/);
  expect(service.buildContextSync(userId).content).not.toContain(rule);
  for (const decision of ["cancel", "confirm"] as const) {
    const target = await invoke("忘记澄灯每分钟的限额", {
      action: "forget",
      query: "澄灯每分钟",
    });
    const preview = await handleMemoryAction(userId, "open", { target });
    expect(preview.state).toBe("preview");
    expect(preview.token).toBeTruthy();
    expect(preview.retained).toContain(signature);
    expect(service.buildContextSync(userId).content).toMatch(/31/);
    const reply = await handleMemoryAction(userId, decision, { target, token: preview.token });
    expect(reply.state).toBe(decision === "cancel" ? "cancelled" : "done");
  }
  await send("澄灯的规则是什么？");
  expect(calls[0].body).not.toMatch(/澄灯每分钟\s*(23|31)/);
  expect(calls[0].body).toContain(signature);
}, 30000);

it("does not authorize a quotation or an invented confirmation in model arguments", async () => {
  await send("请翻译「" + request + "」", remember);
  expect(service.buildContextSync(userId).recordCount).toBe(0);
  await send(request, { ...remember, confirm: true, token: "invented" });
  expect(service.buildContextSync(userId).recordCount).toBe(0);
}, 30000);

it.each([undefined, 1050])("withdraws complete memory records on a later request in the same Pi run (cap=%s)", async cap => {
  if (cap) replaceContextPreferences(userId, undefined, { memory: { maxTokens: cap } });
  const rows = Array.from({ length: 6 }, (_, i) =>
    `签印起点${i}：` + "装订要求".repeat(78) + `\n签印终点${i}`,
  );
  for (const [i, content] of rows.entries()) {
    await service.change(userId, { action: "create", operationId: "seal-" + i, kind: "preference", content });
  }
  await send(request, remember, {
    duringCall: async () => {
      await service.setEnabled(userId, false);
      await service.setEnabled(userId, true);
    },
  });
  expect(calls).toHaveLength(3);
  for (const { body } of calls.slice(0, 2)) {
    const seen = rows.filter((_, i) => body.includes("签印起点" + i));
    expect(seen.length).toBeGreaterThan(0);
    if (cap) expect(seen.length).toBeLessThan(rows.length);
    else expect(seen).toEqual(rows);
    for (const row of seen) expect(body).toContain(JSON.stringify(row).slice(1, -1));
  }
  expect(calls[2].body).toContain(request);
  expect(calls[2].body).not.toMatch(/签印起点|装订要求|签印终点/);
}, 30000);

it("does not revive a fact forgotten between host admission and the first memory call", async () => {
  const fact = await service.change(userId, {
    action: "create", operationId: randomUUID(), kind: "preference", content: preference,
  });
  await send(request, remember, {
    duringCall: () => service.change(userId, {
      action: "forget", operationId: randomUUID(), id: fact.id, expectedVersion: fact.version,
    }),
  });
  expect(calls[1].names).toContain("memory");
  expect(service.projectionState(userId).current).toEqual([]);
}, 30000);

it.each(["once", "cancel"] as const)("cannot renew a %s decision on regeneration", async decision => {
  const fact = await service.change(userId, {
    action: "create", operationId: randomUUID(), kind: "preference", content: "周报先给背景",
  });
  const { run, activity } = await send(request, remember);
  const target = { threadId: run.threadId, runId: run.id, taskId: activity!.taskId, callId: activity!.callId };
  const review = await handleMemoryAction(userId, "open", { target });
  expect(review.state).toBe("scope");
  await handleMemoryAction(userId, decision, { target, token: review.token });
  await service.change(userId, {
    action: "forget", operationId: randomUUID(), id: fact.id, expectedVersion: fact.version,
  });
  const replay = await send(request, remember, {
    resend: { threadId: run.threadId, messageId: run.assistantParentId! },
  });
  expect(replay.run.assistantParentId).toBe(run.assistantParentId);
  expect(service.projectionState(userId).current).toEqual([]);
}, 30000);

it("revokes the tool even after successful native discovery", async () => {
  await send(request, remember, {
    duringCall: async () => {
      await service.setEnabled(userId, false);
      await service.setEnabled(userId, true);
    },
  });
  expect(calls[1].names).toContain("memory");
  expect(service.buildContextSync(userId).recordCount).toBe(0);
}, 30000);

it("keeps memory outside tools_list, guest, group, temporary and disabled conversations", async () => {
  expect(resolveHarnessToolExposure({ source: "tools_list" }).exposedToolIds).not.toContain(
    "memory",
  );
  for (const options of [
    { audience: "guest" },
    { audience: "group" },
    { temporary: true },
    {},
  ] as const) {
    if (!Object.keys(options).length) await service.setEnabled(userId, false);
    await send(request, remember, options);
    expect(calls[0].body).not.toContain("Personal memory:");
    expect(calls.every((call) => !call.names.includes("memory"))).toBe(true);
    expect((await service.getOverview(userId)).records).toHaveLength(0);
  }
}, 45000);

it("honors an owner binding, but never advertises writes on an unmigrated account", async () => {
  await invoke(request, remember, "owner");
  expect(service.buildContextSync(userId).content).toContain("周报先给结论");
  reopen(true);
  await service.createManual(userId, { kind: "preference", content: "旧偏好继续可读" });
  await service.setEnabled(userId, false);
  await service.setEnabled(userId, true);
  await send(request, remember);
  expect(calls[0].body).toContain("旧偏好继续可读");
  expect(calls[0].body).not.toContain("Personal memory:");
  expect(calls.every((call) => !call.names.includes("memory"))).toBe(true);
  expect((await service.getOverview(userId)).records).toHaveLength(1);
}, 30000);

it("links a remembered preference to its user message and always requests review for a change", async () => {
  const original = await invoke(request, remember);
  const target = await invoke("你为什么记得周报先给结论？", {
    action: "source",
    query: "周报",
  });
  const view = await handleMemoryAction(userId, "open", { target });
  expect(view).toMatchObject({
    state: "source",
    source: { type: "conversation", threadId: original.threadId },
  });
  if (view.source?.type !== "conversation") throw Error("Missing user message");
  expect(threadService.getMessageById(view.source.userMessageId, userId)?.content).toBe(
    request,
  );
  const content = "周报写详细些";
  const args = { action: "correct", query: "周报", content };
  const single = await invoke("这次" + content, args);
  expect((await handleMemoryAction(userId, "open", { target: single })).state).toBe("none");
  for (const decision of ["once", "apply"] as const) {
    const target = await invoke(content, args);
    const scope = await handleMemoryAction(userId, "open", { target });
    expect(scope.state).toBe("scope");
    expect(service.buildContextSync(userId).content).toContain(preference);
    const decisionView = await handleMemoryAction(userId, decision, {
      target,
      token: scope.token,
    });
    expect(decisionView.state).toBe(decision === "once" ? "none" : "done");
  }
  expect(service.buildContextSync(userId).content).toContain(content);
  const expired = await handleMemoryAction(userId, "open", { target: original });
  expect(expired.state).toBe("expired");
}, 30000);

it("requires a fresh confirmation when a selected target changes", async () => {
  for (const content of ["澄灯每分钟 23 次", "澄灯请求需要签名"]) {
    await service.change(userId, {
      operationId: randomUUID(),
      action: "create",
      kind: "constraint",
      content,
    });
  }
  const target = await invoke("忘记澄灯", { action: "forget", query: "澄灯" });
  const choices = await handleMemoryAction(userId, "open", { target });
  expect(choices.state).toBe("choose");
  expect(choices.choices).toHaveLength(2);
  const choice = choices.choices!.find((item) => item.content.includes("23"))!.id;
  const preview = await handleMemoryAction(userId, "select", {
    target,
    token: choices.token,
    choice,
  });
  expect(preview.state).toBe("preview");
  const edit = await invoke("澄灯每分钟改成 31 次", {
    action: "correct",
    query: "澄灯每分钟",
    content: "澄灯每分钟 31 次",
  });
  const review = await handleMemoryAction(userId, "open", { target: edit });
  expect(review.state).toBe("scope");
  expect((await handleMemoryAction(userId, "apply", { target: edit, token: review.token })).state).toBe("done");
  const changed = await handleMemoryAction(userId, "confirm", { target, token: preview.token });
  expect(changed).toMatchObject({
    state: "preview",
    changed: true,
    content: "澄灯每分钟 31 次",
  });
  expect(changed.token).not.toBe(preview.token);
  expect(service.buildContextSync(userId).recordCount).toBe(2);
  await handleMemoryAction(userId, "confirm", { target, token: changed.token });
  expect(service.buildContextSync(userId).recordCount).toBe(1);
  expect(service.buildContextSync(userId).content).toContain("签名");
}, 30000);

it("rolls back a failed fact write and consumes the source only once on retry", async () => {
  withMemoryDatabase(root, userId, (db) =>
    db.exec(
      "CREATE TRIGGER reject_write BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
    ),
  );
  const target = await invoke(request, remember);
  expect(calls[2].body).not.toContain("fixture failure");
  expect(service.buildContextSync(userId).recordCount).toBe(0);
  const failed = await handleMemoryAction(userId, "open", { target });
  expect(failed.state).toBe("failed");
  withMemoryDatabase(root, userId, (db) => db.exec("DROP TRIGGER reject_write"));
  agentRunStore.evictCachedRun(target.runId);
  reopen();
  for (let click = 0; click < 2; click++) {
    expect(
      (await handleMemoryAction(userId, "retry", { target, token: failed.token })).state,
    ).toBe("done");
  }
  expect(service.buildContextSync(userId).recordCount).toBe(1);
  expect(service.buildContextSync(userId).content).toContain(preference);
}, 30000);
