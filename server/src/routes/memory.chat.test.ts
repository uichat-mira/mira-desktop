import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getSqlite } from "@/db";
import type { MemoryService } from "@/memory/memory.service";
import fs from "node:fs";
import { account, closeMemoryRoutes, openMemoryRoutes, openMemoryService, seedTurn } from "@/test-support/memory-routes";
import { ScheduleRepository } from "@/db/repositories/schedule.repository";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { definitionSchema } from "@/schedules/definition";
import { discardMemoryIndex } from "@/memory/recall";
import { utilityModel } from "@/language-models/utility-model";
import { beforeModelSend } from "@/language-models/request-guard";
import { FileMemoryRepository } from "@/memory/file-memory.repository";
import { createMemoryService } from "@/memory/memory-store";
import { memoryPaths } from "@/memory/memory-layout";
import { executeMemoryAction } from "@/memory/chat-action";
import { withMemoryDatabase } from "@/memory/memory-versions";
import type { MemoryChatRequest, MemoryChatView } from "@ui-chat-mira/core";

let app: FastifyInstance,
  root: string,
  user: ReturnType<typeof account>,
  service: MemoryService,
  owner: number;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));
beforeEach(async () => {
  ({ app, root, owner, user, service } = await openMemoryRoutes("chat-actions"));
});
afterEach(() => closeMemoryRoutes(app, root));

function restart() {
  service = openMemoryService(root);
}

function turn(content: string, overrides: Record<string, unknown> = {}) {
  const { parent, assistant, target } = seedTurn(owner, service, content, overrides);
  const post = (cmd: string, data: Partial<MemoryChatRequest> = {}, headers = user.headers) =>
    app.inject({
      method: "POST",
      url: "/memory/chat/" + cmd,
      headers,
      payload: { target, ...data },
    });
  const view = async (
    cmd = "open",
    token?: string,
    choice?: string,
  ): Promise<MemoryChatView> => {
    const res = await post(cmd, { token, choice });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data;
  };
  return {
    parent,
    assistant,
    target,
    post,
    view,
    invoke: (args: object) => executeMemoryAction({ userId: owner, ...target }, args),
  };
}

it("upgrades only on explicit request, keeps enabled separate and locates an exact source",async()=>{
 const call=(url:string,payload:object,method:"POST"|"PUT"="POST")=>app.inject({method,headers:user.headers,url:"/memory/"+url,payload});
 await new FileMemoryRepository(root).updateSettings(owner,{enabled:false});
 service=createMemoryService(root,{propose:vi.fn()});
 expect((await call("upgrade",{})).statusCode).toBe(400);
 expect(service.hasVersionedStore(owner)).toBe(false);
 expect((await call("upgrade",{confirm:true})).json().data).toMatchObject({enabled:false,autoRemember:false});
 expect((await call("auto-remember",{enabled:"false"},"PUT")).statusCode).toBe(400);
 await service.setEnabled(owner,true);
 expect((await call("auto-remember",{enabled:true},"PUT")).json().data.autoRemember).toBe(true);
 const t=turn("记住，" + preference);
 await t.invoke(remember);
 const [record]=states();
 await service.setEnabled(owner,false);
 service=createMemoryService(root,{propose:vi.fn()});
 expect(await service.getOverview(owner)).toMatchObject({enabled:false,autoRemember:true});
 const target={id:record.id,expectedVersion:1};
 expect((await call("source",target)).json().data).toMatchObject({threadId:"thread",userMessageId:t.parent});
 const updated=await call("changes",{...target,operationId:"update-note",action:"replace",kind:"preference",content:"周报先列出结论和风险"});
 expect(updated.statusCode).toBe(200);
 expect((await call("source",target)).statusCode).toBe(404);
 expect((await call("changes",{...target,operationId:"stale",action:"forget"})).statusCode).toBe(409);
 const stalePreview=await call("changes",{...target,expectedVersion:2,operationId:"stale-preview",action:"forget",expectedAffected:[{id:"obsolete",version:1}]});
 expect(stalePreview.statusCode).toBe(409);
 const saved=await call("changes",{...target,expectedVersion:2,operationId:"remove-note",action:"forget",expectedAffected:[]});
 expect(saved.statusCode).toBe(200);
 expect((await service.getOverview(owner)).records).toHaveLength(0);
 expect((await call("changes",{operationId:"restore-note",action:"undo",receiptId:saved.json().data.receiptId})).statusCode).toBe(200);
 expect((await service.getOverview(owner)).records[0].content).toBe("周报先列出结论和风险");
});

const states = () => service.projectionState(owner).current;
const topics = () => states().map((r) => r.content);
const preference = "我喜欢周报先给结论";
const remember = { action: "remember", kind: "preference", content: preference };
const postMemory = (route: string, payload: object, headers = user.headers) =>
  app.inject({ method: "POST", url: "/memory/" + route, headers, payload });
const ask = async (question: string) => {
  const res = await postMemory("ask", { question });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().data;
};

it("C08 retires a mixed instruction, preserves the signature and recomputes with the new rate", async () => {
  const model = vi.spyOn(utilityModel, "generateText").mockResolvedValue('{"ids":[0]}');
  try {
    const save = (text: string, changes: Parameters<MemoryService["recordConversation"]>[2]) => {
      const source = turn(text);
      return service.recordConversation(
        owner,
        service.admitConversation(owner, {
          type: "conversation",
          threadId: "thread",
          userMessageId: source.parent,
          assistantMessageId: source.assistant,
        }),
        changes,
      );
    };
    const limit = "接口I每分钟 100 次",
      sign = "接口I每次都要签名";
    const [a, b] = await save(
      limit + "，" + sign,
      [limit, sign].map((content, i) => ({
        action: "create" as const,
        kind: "constraint" as const,
        operationId: "rule-" + i,
        content,
      })),
    );
    const mixed = "调用接口I带签名并按每分钟 100 次限流";
    await save(mixed, [
      {
        action: "create",
        kind: "fact",
        operationId: "both",
        content: mixed,
        support: [
          [
            { id: a.id, version: a.version },
            { id: b.id, version: b.version },
          ],
        ],
      },
    ]);
    expect(topics()).toContain(mixed);
    const content = "接口I每分钟 1000 次";
    await service.change(owner, {
      action: "replace",
      operationId: "new-rate",
      id: a.id,
      expectedVersion: a.version,
      kind: "constraint",
      content,
    });
    restart();
    expect(topics().sort()).toEqual([content, sign].sort());
    expect(await ask("接口I两分钟最多能发几次")).toMatchObject({
      calculation: { total: 2000 },
      sources: [{ text: content }],
    });
    expect(await ask("接口I还需要签名吗？")).toMatchObject({ sources: [{ text: sign }] });
    expect(JSON.stringify(model.mock.calls.map((call) => call[1]))).not.toContain("每分钟 100 次");
  } finally {
    model.mockRestore();
  }
});

it("answers with checked evidence only and never stores a question or a guessed value", async () => {
  const model = vi.spyOn(utilityModel, "generateText").mockResolvedValue('{"ids":[0]}');
  try {
    const original = await setupRate();
    const next = await service.change(owner, {
      id: original.id,
      expectedVersion: 1,
      action: "replace",
      operationId: "next",
      kind: "constraint",
      content: "澄灯每分钟 31 次",
    });
    turn("第23次记录");
    const other = account();
    const before = getSqlite().prepare("select total_changes() n").get();
    const view = service.projectionState(owner);
    expect(await ask("澄灯")).toMatchObject({ kind: "matches" });
    expect(model).not.toHaveBeenCalled();
    expect(await ask("两分钟最多能发几次")).toMatchObject({
      calculation: { total: 62 },
      sources: [{ source: { type: "manual" } }],
    });
    const old = await ask("之前是每分钟 23 次吗");
    expect(old.sources).toMatchObject([
      { text: "澄灯每分钟 23 次", period: "past", source: { type: "conversation" } },
    ]);
    const { id, version, period, source } = old.sources[0];
    const proof = { revision: old.revision, sources: [{ id, version, period, source }] };
    expect((await postMemory("verify", proof)).statusCode).toBe(200);
    expect((await postMemory("verify", proof, other.headers)).statusCode).toBe(409);

    expect(await ask("之前是每分钟 72 次吗")).toMatchObject({ kind: "insufficient" });
    expect(getSqlite().prepare("select total_changes() n").get()).toEqual(before);
    expect(service.projectionState(owner)).toEqual(view);
    await service.change(owner, {
      id: next.id,
      expectedVersion: next.version,
      action: "forget",
      operationId: "drop",
    });
    expect((await postMemory("verify", proof)).statusCode).toBe(409);
    discardMemoryIndex();
    restart();
    expect(await ask("之前是每分钟 23 次吗")).toMatchObject({ kind: "insufficient", sources: [] });
    expect(await ask("两分钟最多能发几次")).toMatchObject({ kind: "insufficient" });
    const kept = await ask("澄灯请求还要签名吗？");
    expect(kept.sources).toMatchObject([{ text: "澄灯每次都要签名", source }]);
    expect(JSON.stringify(model.mock.calls.at(-1)?.[1])).not.toMatch(/每分钟|46 次/);
    await service.setEnabled(owner, false);
    expect((await postMemory("ask", { question: "签名" })).statusCode).toBe(409);
    expect(model).toHaveBeenCalledTimes(3);
  } finally {
    model.mockRestore();
  }
});
it("rejects removed originals, stale model results, fabricated citations and ambiguous rates", async () => {
  const model = vi
    .spyOn(utilityModel, "generateText")
    .mockResolvedValue('{"ids":[77],"text":"invented"}');
  try {
    const { parent } = turn("暮雪会议安排在白楼二层");
    expect(await ask("暮雪会议在哪？")).toMatchObject({ kind: "insufficient" });
    model.mockImplementationOnce(async (_id, _messages, opts) => {
      opts[beforeModelSend]?.();
      getSqlite().prepare("DELETE FROM messages WHERE id=?").run(parent);
      return '{"ids":[0]}';
    });
    const stale = await postMemory("ask", { question: "暮雪会议在哪？" });
    expect(stale.statusCode).toBe(409);
    expect(stale.body).not.toContain("白楼");
    for (const content of ["服务一每分钟 12 次", "服务二每分钟 14 次"])
      await service.change(owner, {
        operationId: randomUUID(),
        action: "create",
        kind: "constraint",
        content,
      });
    expect(await ask("两分钟最多能发几次")).toMatchObject({ kind: "insufficient" });
    expect(model).toHaveBeenCalledTimes(2);
  } finally {
    model.mockRestore();
  }
});

async function setupRate() {
  const original = turn("澄灯每分钟 23 次，每次都要签名");
  const admission = service.admitConversation(owner, {
    type: "conversation",
    threadId: "thread",
    userMessageId: original.parent,
    assistantMessageId: original.assistant,
  });
  const [rate] = await service.recordConversation(
    owner,
    admission,
    ["澄灯每分钟 23 次", "澄灯每次都要签名"].map((content, i) => ({
      action: "create" as const,
      operationId: "create" + i,
      content,
      kind: "constraint" as const,
    })),
  );
  return rate;
}
it.each([
  ["长期客户可以免押金", "客户可以免押金"],
  ["默认值必须保留", "值必须保留"],
  ["以后周报先给结论", "周报先给结论"],
])("keeps the full source for %s regardless of the model echo", async (body, short) => {
  for (const content of [undefined, short, body]) {
    const t = turn("记住，" + body);
    await t.invoke({ action: "remember", content });
    const choice = await t.view();
    expect(choice).toMatchObject({ state: "scope", content: body });
    await t.view("once", choice.token);
    expect(topics()).toEqual([]);
  }
});

it("never promotes a proposed addition to replacement, even on a unique word match", async () => {
  const agreement = "客户发货前需要质检批准";
  const saved = await service.change(owner, {
    action: "create", operationId: randomUUID(), kind: "constraint", content: agreement,
  });
  const request = turn("以后发货清单格式改成横版");
  await request.invoke({ action: "remember" });
  const view = await request.view();
  expect(topics()).toEqual([agreement]);
  expect(view).toMatchObject({
    state: "scope", action: "remember",
    choices: [{ id: saved.id, content: agreement }],
  });
  expect((await request.view("confirm", view.token)).state).toBe("scope");
  expect((await request.view("apply", view.token)).state).toBe("done");
  expect(topics()).toHaveLength(2);
  expect(service.projectionState(owner).current).toContainEqual(expect.objectContaining({
    id: saved.id, version: saved.version, content: agreement, kind: "constraint",
  }));
});

it("requires an owner decision even when an opposite instruction shares no literal subject", async () => {
  const original = "对外通信必须附密文";
  await service.change(owner, {
    action: "create", operationId: randomUUID(), kind: "constraint", content: original,
  });
  const proposal = turn("以后邮件使用明文");
  await proposal.invoke({ action: "remember", kind: "fact" });
  const pending = await proposal.view();
  expect(pending).toMatchObject({ state: "scope", action: "remember" });
  expect(topics()).toEqual([original]);
  await proposal.view("cancel", pending.token);
  expect((await proposal.view("apply", pending.token)).state).toBe("cancelled");
  expect(topics()).toEqual([original]);
});

it("selection only identifies an edit, and a new agreement expires its authorization", async () => {
  for (const content of ["海报使用蓝色边框", "海报使用浅色背景"]) {
    await service.change(owner, {
      operationId: randomUUID(), action: "create", kind: "preference", content,
    });
  }
  const edit = turn("以后海报使用竖版");
  await edit.invoke({ action: "correct", query: "海报" });
  const choices = await edit.view();
  expect(choices.state).toBe("choose");
  const selected = choices.choices![0];
  const review = await edit.view("select", choices.token, selected.id);
  expect(review).toMatchObject({
    state: "scope", previousContent: selected.content, content: "以后海报使用竖版",
  });
  expect((await edit.view("apply", choices.token)).state).toBe("scope");
  restart();
  expect(await edit.view()).toEqual(review);
  await service.change(owner, {
    operationId: randomUUID(), action: "create", kind: "constraint", content: "海报使用横版",
  });
  expect((await edit.view("apply", review.token)).state).toBe("expired");
  expect(topics().sort()).toEqual(["海报使用蓝色边框", "海报使用浅色背景", "海报使用横版"].sort());
});

it("persists once, locates a real source, checks the owner and rejects stale undo", async () => {
  const t = turn("记住，" + preference + "。");
  expect(await t.invoke(remember)).toContain("已记住");
  restart();
  expect(await t.invoke(remember)).toContain("已记住");
  expect(topics()).toEqual([preference]);
  const view = await t.view();
  expect(view).toMatchObject({ action: "remember", state: "done" });
  expect((await t.post("undo", { token: view.token }, account().headers)).statusCode).toBe(404);
  expect((await t.post("open", { target: { ...t.target, taskId: 7 } })).statusCode).toBe(404);
  const why = turn("周报先给结论的依据是什么？");
  await why.invoke({ action: "source", query: "周报" });
  expect(await why.view()).toMatchObject({
    state: "source",
    source: { type: "conversation", userMessageId: t.parent },
  });
  const change = turn("周报写详细些。");
  await change.invoke({ action: "correct", query: "周报", content: "周报写详细些" });
  const ask = await change.view();
  expect(ask.state).toBe("scope");
  expect(topics()).toEqual([preference]);
  await change.view("apply", ask.token);
  expect(topics()).toEqual(["周报写详细些"]);
  expect((await t.view("undo", view.token)).state).toBe("expired");
  getSqlite().prepare("UPDATE messages SET content='edited' WHERE id=?").run(t.parent);
  expect((await t.post("open")).statusCode).toBe(404);
});
it("does not learn temporary instructions, model suggestions, quotes or unverified instructions", async () => {
  for (const text of [
    "这次周报写详细些",
    "帮我翻译：记住，以后周报先给结论",
    "记住，以后周报先给结论吗？",
    "你好",
    "不要记住周报先给结论",
  ]) {
    const t = turn(text);
    await t.invoke(remember);
    expect((await t.view()).state).toBe("none");
  }
  const untrusted = turn("记住，" + preference);
  await expect(untrusted.invoke({ ...remember, confirm: true })).rejects.toThrow();
  for (const scope of [
    { temporary: true },
    { disabled: true },
    { child: true },
    { audience: "shared" },
    { audience: "unknown" },
    { scheduled: true },
  ]) {
    await expect(turn("记住，以后周报先给结论", scope).invoke(remember)).rejects.toThrow();
  }
  expect(topics()).toEqual([]);
});
it("refreshes the exact impact, requires explicit confirmation and accepts undo once", async () => {
  const rate = await setupRate();
  initializeScheduleDatabase();
  const db = getSqlite();
  new ScheduleRepository(db).create(owner, randomUUID(), definitionSchema.parse({
    title: "澄灯提醒",
    instructions: "按原约定两分钟 46 次，请复核",
    purpose: "reminder",
    rule: { kind: "once", start: "2030-03-12T08:00:00+08:00", zone: "Asia/Shanghai" },
  }), Date.parse("2030-03-11T08:00:00+08:00"));
  const readPlan = () => db.prepare("SELECT * FROM schedule_plans WHERE owner=?").all(owner);
  const scheduled = readPlan();
  expect(scheduled).toHaveLength(1);
  const change = turn("澄灯每分钟改成 31 次");
  await change.invoke({ action: "correct", content: "澄灯每分钟 31 次", query: "澄灯" });
  const review = await change.view();
  expect(review).toMatchObject({
    state: "scope", previousContent: "澄灯每分钟 23 次", content: "澄灯每分钟 31 次",
  });
  expect(topics()).toContain("澄灯每分钟 23 次");
  expect((await change.view("apply", review.token)).state).toBe("done");
  expect(topics().sort()).toEqual(["澄灯每分钟 31 次", "澄灯每次都要签名"].sort());
  const drop = turn("忘记这条限额");
  await drop.invoke({ action: "forget", query: "限额" });
  const preview = await drop.view();
  expect(preview).toMatchObject({ state: "preview", content: "澄灯每分钟 31 次" });
  expect((await drop.post("confirm")).statusCode).toBe(400);
  await service.change(owner, {
    action: "replace",
    operationId: "later",
    kind: "constraint",
    id: rate.id,
    expectedVersion: 2,
    content: "澄灯每分钟 37 次",
  });
  const updated = await drop.view("confirm", preview.token);
  expect(updated).toMatchObject({
    changed: true,
    state: "preview",
    content: "澄灯每分钟 37 次",
  });
  expect(updated.token).not.toBe(preview.token);
  expect(updated.retained).toContain("澄灯每次都要签名");
  restart();
  expect((await drop.view("confirm", preview.token)).state).toBe("preview");
  const [done, again] = await Promise.all([
    drop.view("confirm", updated.token),
    drop.view("confirm", updated.token),
  ]);
  expect(done).toMatchObject({ state: "done", action: "forget" });
  expect(done).toEqual(again);
  expect(topics()).toEqual(["澄灯每次都要签名"]);
  expect((await drop.view("undo", done.token)).state).toBe("undone");
  expect((await drop.view("undo", done.token)).state).toBe("undone");
  expect(states().find((r) => r.id === rate.id)?.version).toBe(5);
  const repeat = turn("忘记这条限额");
  await repeat.invoke({ action: "forget", query: "限额" });
  const fresh = await repeat.view();
  expect(fresh.state).toBe("preview");
  expect((await repeat.view("confirm", fresh.token)).state).toBe("done");
  restart();
  expect(topics()).toEqual(["澄灯每次都要签名"]);
  await drop.view("undo", done.token);
  expect(topics()).toEqual(["澄灯每次都要签名"]);
  expect(readPlan()).toEqual(scheduled);
});
it("selects a target, previews indirect effects and keeps cancellation terminal", async () => {
  const rate = await setupRate();
  const source = service.admitConversation(owner, {
    type: "conversation",
    threadId: "thread",
    userMessageId: "calc",
    assistantMessageId: "math",
  });
  await service.recordConversation(owner, source, [
    {
      action: "create",
      operationId: "derive",
      content: "旧排程两分钟 46 次",
      kind: "fact",
      support: [[{ id: rate.id, version: 1 }]],
    },
  ]);
  await service.change(owner, {
    action: "create",
    operationId: "more",
    kind: "constraint",
    content: "青汀每分钟 21 次",
  });
  const drop = turn("忘记这条限额");
  await drop.invoke({ action: "forget" });
  const ask = await drop.view();
  expect(ask.choices).toHaveLength(2);
  const preview = await drop.view("select", ask.token, rate.id);
  expect(preview.affected).toEqual(["旧排程两分钟 46 次"]);
  const manual = await app.inject({
    method: "POST",
    url: "/memory/preview",
    headers: user.headers,
    payload: { id: rate.id, expectedVersion: 1 },
  });
  expect(manual.json().data.affected).toEqual([
    { id: states().find((r) => r.content === preview.affected![0])!.id, version: 1 },
  ]);
  expect(preview.retained).toEqual(["澄灯每次都要签名"]);
  expect((await drop.view("cancel", preview.token)).state).toBe("cancelled");
  expect((await drop.view("confirm", preview.token)).state).toBe("cancelled");
  expect(states()).toHaveLength(4);
});
it("keeps the original shared instruction on a persona correction or a mixed proposal", async () => {
  const weekly = turn("记住，周报先给结论");
  await weekly.invoke({ action: "remember", content: "周报先给结论" });
  const review = await weekly.view();
  expect(review.state).toBe("scope");
  expect(topics()).toEqual([]);
  expect((await weekly.view("apply", review.token)).state).toBe("done");
  const shared = turn("记住，所有人格都叫我小船");
  expect(await shared.invoke({ action: "remember", content: "所有人格都叫我小船" })).not.toContain("已记住");
  expect((await shared.view()).state).toBe("none");
  const before = topics();
  expect(before).toEqual(["周报先给结论"]);
  const edit = turn("以后只有知薇叫我小船");
  expect(await edit.invoke({ action: "correct", query: "小船" })).toContain("需本人确认目标人格");
  const unknown = turn("以后叫我小船");
  expect(await unknown.invoke({ action: "remember" })).toContain("仅当前人格、所有人格还是仅这次");
  const mixed = turn("以后叫我小船，周报先给结论");
  expect(await mixed.invoke({ action: "correct", query: "周报" })).toContain("分开核对");
  restart();
  for (const t of [edit, unknown, mixed]) expect((await t.view()).state).toBe("none");
  expect(topics()).toEqual(before);
});

it.each(["remember", "correct"] as const)(
  "expires a pre-upgrade %s retry with a now-personal source on restart",
  async (action) => {
    const text = "以后只有希尔薇叫我小船";
    const t = turn(text);
    await t.invoke({ action });
    // Retain the real host binding and simulate a failure saved by an older
    // version that accepted the personal wording as a shared write.
    const token = randomUUID();
    withMemoryDatabase(root, owner, (db) => {
      db.prepare(
        "UPDATE chat_actions SET state=json_set(state,'$.state','failed','$.retry','commit'," +
        "'$.kind','preference','$.token',?,'$.content',?,'$.barrier',(SELECT barrier FROM settings))",
      ).run(token, text);
    });
    restart();
    expect((await t.view("retry", token)).state).toBe("expired");
    expect((await t.view("retry", token)).state).toBe("expired");
    expect(topics()).toEqual([]);
  },
);

it.each([false, true])("binds a failed edit retry to the reviewed versions (intervening write %s)", async (changed) => {
  const original = "海报使用浅色背景";
  const replacement = "以后海报使用深色背景";
  const saved = await service.change(owner, {
    action: "create", operationId: randomUUID(), kind: "preference", content: original,
  });
  const request = turn(replacement);
  await request.invoke({ action: "correct", query: "海报" });
  const review = await request.view();
  expect(review).toMatchObject({ state: "scope", previousContent: original, content: replacement });
  withMemoryDatabase(root, owner, (db) => db.exec(
    "CREATE TRIGGER offline BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'fixture'); END",
  ));
  const failed = await request.view("apply", review.token);
  expect(failed).toMatchObject({ state: "failed", retry: "commit" });
  expect(topics()).toEqual([original]);
  withMemoryDatabase(root, owner, (db) => db.exec("DROP TRIGGER offline"));
  restart();
  if (changed) {
    await service.change(owner, {
      action: "create", operationId: randomUUID(), kind: "constraint", content: "海报沿用旧版",
    });
  }
  const result = await request.view("retry", failed.token);
  expect(await request.view("retry", failed.token)).toEqual(result);
  if (changed) {
    expect(result.state).toBe("expired");
    expect(topics()).toContain(original);
    expect(topics()).not.toContain(replacement);
  } else {
    expect(result.state).toBe("done");
    expect(service.projectionState(owner).current).toMatchObject([
      { id: saved.id, version: saved.version + 1, content: replacement },
    ]);
    expect((await request.view("undo", result.token)).state).toBe("undone");
    expect(topics()).toEqual([original]);
  }
});

it("rolls back a failed publication, retries with no duplicate and rejects a revoked grant", async () => {
  const t = turn("记住，" + preference);
  withMemoryDatabase(root, owner, (db) =>
    db.exec(
      "CREATE TRIGGER offline BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'fixture'); END",
    ),
  );
  expect(await t.invoke(remember)).toContain("未成功");
  expect(topics()).toHaveLength(0);
  const failure = await t.view();
  expect(failure.state).toBe("failed");
  withMemoryDatabase(root, owner, (db) => db.exec("DROP TRIGGER offline"));
  restart();
  const saved = await t.view("retry", failure.token);
  expect(saved.state).toBe("done");
  expect(await t.view("retry", failure.token)).toEqual(saved);
  await service.setEnabled(owner, false);
  await service.setEnabled(owner, true);
  expect((await t.post("undo", { token: saved.token })).statusCode).toBe(409);
  expect(topics()).toEqual([preference]);
});

it("enables explicit memory on a new profile without importing existing V1 data", async () => {
  service = createMemoryService(root, { propose: vi.fn() });
  const existing = owner + 1;
  const paths = memoryPaths(root, existing);
  await new FileMemoryRepository(root).updateSettings(existing, { enabled: false });
  expect(service.hasVersionedStore(existing)).toBe(false);
  expect((await service.getOverview(existing)).enabled).toBe(false);
  expect(fs.existsSync(paths.database)).toBe(false);
  expect(await service.getOverview(owner)).toEqual({
    enabled: true,
    autoRemember: false,
    records: [],
  });
  const t = turn("记住，" + preference);
  await t.invoke(remember);
  service = createMemoryService(root, { propose: vi.fn() });
  expect((await t.view()).state).toBe("done");
  expect(topics()).toEqual([preference]);
});
it("keeps punctuation in user facts and never replaces an independent rule by topic alone", async () => {
  const t = turn("记住，澄灯预算 3.1 元");
  await t.invoke({ action: "remember", content: "澄灯预算 31 元" });
  expect((await t.view()).state).toBe("none");
  await turn("记住，" + preference).invoke(remember);
  const additional = turn("记住，周报发给运营组");
  await additional.invoke({ action: "remember", content: "周报发给运营组" });
  const review = await additional.view();
  expect(review).toMatchObject({ state: "scope", action: "remember", content: "周报发给运营组" });
  expect(topics()).toEqual([preference]);
  await additional.view("apply", review.token);
  expect(topics().sort()).toEqual([preference, "周报发给运营组"].sort());
  const edit = turn("把周报改成 PDF");
  await edit.invoke({ action: "correct", query: "周报" });
  expect((await edit.view()).state).not.toBe("done");
  expect(topics().sort()).toEqual([preference, "周报发给运营组"].sort());
});
it("expires a failed creation after another writer saved and forgot it", async () => {
  const t = turn("记住，" + preference);
  withMemoryDatabase(root, owner, (db) =>
    db.exec(
      "CREATE TRIGGER offline BEFORE INSERT ON operations BEGIN SELECT RAISE(ABORT,'fixture'); END",
    ),
  );
  await t.invoke(remember);
  const failed = await t.view();
  expect(failed.state).toBe("failed");
  withMemoryDatabase(root, owner, (db) => db.exec("DROP TRIGGER offline"));
  const saved = await service.change(owner, {
    action: "create",
    operationId: "manual",
    kind: "preference",
    content: preference,
  });
  const why = turn("周报这条偏好的来源是什么？");
  await why.invoke({ action: "source", query: "周报" });
  expect(await why.view()).toMatchObject({ state: "source", source: { type: "manual" } });
  await service.change(owner, {
    action: "forget",
    operationId: "forgot",
    id: saved.id,
    expectedVersion: saved.version,
  });
  restart();
  expect((await t.view("retry", failed.token)).state).toBe("expired");
  expect((await why.view()).state).toBe("expired");
  expect(topics()).toEqual([]);
});

it("does not mistake a shared unit or suffix for the project and rechecks edited sources", async () => {
  await setupRate();
  const wrong = turn("青灯每分钟改成 29 次");
  await wrong.invoke({ action: "correct", query: "每分钟" });
  expect((await wrong.view()).state).toBe("missing");
  expect(topics()).toContain("澄灯每分钟 23 次");
  const first = turn("记住，" + preference);
  await first.invoke(remember);
  const review = await first.view();
  expect(review.state).toBe("scope");
  expect((await first.view("apply", review.token)).state).toBe("done");
  const why = turn("周报偏好的来源是什么？");
  await why.invoke({ action: "source", query: "周报" });
  expect((await why.view()).state).toBe("source");
  getSqlite()
    .prepare("UPDATE messages SET content='原话已被改写' WHERE id=?")
    .run(first.parent);
  expect(await why.view()).toEqual({ state: "missing", action: "source" });
});
