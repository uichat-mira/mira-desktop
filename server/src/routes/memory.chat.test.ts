import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import {
  initializeAuthDatabase,
  createLocalLoginAccessToken,
  verifyScheduleLogin,
} from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { ScheduleRepository } from "@/db/repositories/schedule.repository";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { definitionSchema } from "@/schedules/definition";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories/user.repository";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { sendRouteError } from "@/utils/route-errors";

import { recall, discardMemoryIndex } from "@/memory/recall";
import * as encoding from "@/memory/memory-encoder";
import { utilityModel } from "@/language-models/utility-model";
import { beforeModelSend } from "@/language-models/request-guard";
import memoryRoute from "./memory";
import { FileMemoryRepository } from "@/memory/file-memory.repository";
import { createMemoryService } from "@/memory/memory-store";
import { memoryPaths } from "@/memory/memory-layout";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { executeMemoryAction } from "@/memory/chat-action";
import { withMemoryDatabase } from "@/memory/memory-versions";
import type { MemoryChatRequest, MemoryChatView } from "@ui-chat-mira/core";

function account() {
  const user = userRepository.create({
    username: randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const token = createLocalLoginAccessToken(user);
  const login = verifyScheduleLogin(token)!;
  return { login, headers: { authorization: "Bearer " + token } };
}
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
function restart() {
  service = new MemoryService(
    new VersionedMemoryRepository(root),
    { propose: vi.fn() },
    new FileMemoryTurnLedger(root),
  );
}
beforeEach(async () => {
  vi.stubEnv("SETTINGS_SECRET", randomUUID());
  root = createTimestampedTestArtifactPath("memory", "chat-actions");
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("JWT_SECRET", randomUUID());
  vi.stubEnv("DATABASE_URL", "file:" + path.join(root, "app.sqlite"));
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  user = account();
  owner = user.login.owner;
  restart();
  getSqlite()
    .prepare("INSERT INTO threads(id,user_id,title) VALUES('thread',?,'周报')")
    .run(owner);
  app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(memoryRoute);
});
afterEach(async () => {
  await app.close();
  resetDatabaseClients();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  discardMemoryIndex();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

function turn(content: string, overrides: Record<string, unknown> = {}) {
  const db = getSqlite(),
    runId = randomUUID(),
    assistant = randomUUID(),
    parent = randomUUID();
  const target = { threadId: "thread", runId, taskId: 6, callId: "a".repeat(64) };
  const memoryScope = {
    userId: owner,
    audience: "desktop",
    access: service.accessState(owner).access,
    ...overrides,
  };
  const runtime = {
    durableCandidate: true,
    memoryScope,
    messages: [{ role: "user", content, id: parent }],
  };
  db.prepare(
    "INSERT INTO agent_runs(id,user_id,thread_id,goal_json,status,trace_id,assistant_parent_id,assistant_message_id,runtime_input_json) VALUES (?,?,'thread','{}','running',?,?,?,?)",
  ).run(runId, owner, runId, parent, assistant, JSON.stringify(runtime));
  db.prepare(
    "INSERT INTO messages(id,thread_id,role,content) VALUES (?,'thread','user',?)",
  ).run(parent, content);
  const parts = [
    {
      type: "data",
      name: "durable-activity",
      value: {
        kind: "tool",
        toolId: "memory",
        status: "completed",
        taskId: target.taskId,
        callId: target.callId,
        id: "tool:6",
        conversationId: 1,
      },
    },
  ];
  db.prepare(
    "INSERT INTO messages(id,thread_id,role,content,metadata,parts_json) VALUES(?,'thread','assistant','',?,?)",
  ).run(assistant, JSON.stringify({ agent: { runId } }), JSON.stringify(parts));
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
const search = (query: string, question = query) =>
  recall({ scope: {userId: owner, audience:"desktop"}, query, question });

it("finds an early user message once, rejects changes and never searches temporary or foreign threads", async () => {
  const db=getSqlite();
  vi.spyOn(encoding, "memoryEncoder").mockReturnValue(undefined);
  const first=turn("潮汐计划改在北楼三层");
  db.prepare("INSERT INTO threads(id,user_id,title,temporary) VALUES('temp',?,'',1),('other',?,'',0)").run(owner,account().login.owner);
  const insert=db.prepare("INSERT INTO messages(id,thread_id,role,content) VALUES(?,?,?,?)");
  for(let i=0;i<51;i++) insert.run(randomUUID(),"thread","user","记录条目"+i);
  for(const id of ["temp","other"]) insert.run(randomUUID(),id,"user","潮汐计划在南楼");
  insert.run(randomUUID(),"thread","assistant","潮汐计划在西楼");
  turn("潮汐计划是不是换到东楼了？");
  const found=await search("潮汐计划");
  expect(found.matches).toMatchObject([{text:"潮汐计划改在北楼三层",source:{threadId:"thread",userMessageId:first.parent}}]);
  expect(found.usedVector).toBe(false);
  discardMemoryIndex();
  expect((await search("潮汐计划")).matches).toEqual(found.matches);
  for(const audience of ["shared","unknown"] as const)
    await expect(recall({query:"潮汐计划",question:"潮汐计划",scope:{userId:owner,audience}})).rejects.toThrow();
  db.prepare("UPDATE messages SET content='潮汐计划在中庭' WHERE id=?").run(first.parent);
  expect(found.check).toThrow();
  const edited=await search("潮汐计划");
  expect(edited.matches.map(m=>m.text)).toEqual(["潮汐计划在中庭"]);
  db.prepare("DELETE FROM messages WHERE id=?").run(first.parent);
  expect(edited.check).toThrow();
  expect((await search("潮汐计划")).matches).toEqual([]);
  expect((await service.getOverview(owner)).records).toEqual([]);
});

const cloud = () => ({
  provider: "cloudflare", model: "@cf/baai/bge-m3", dimensions: 2,
  endpoint: "a".repeat(32), credential: randomUUID(), allowCloudTextEgress: true,
});
const embeddingUrl = "/memory/embedding";
const saveModel = (payload: object) => app.inject({ method: "PUT", url: embeddingUrl, headers: user.headers, payload });
const cloudResponse = (init?: RequestInit) => {
  const { text } = JSON.parse(String(init?.body)) as { text: string[] };
  return Response.json({ success: true, result: { data: text.map(() => [1, 0]) } });
};

it("isolates local and cloud traffic in all four Atlas and memory combinations", async () => {
  const { AtlasHost, atlasDatabasePath } = await import("@/atlas/host");
  const { AtlasModelSettings } = await import("@/atlas/model-config");
  const host = new AtlasHost(atlasDatabasePath(root), () => {});
  host.start(null);
  const atlas = new AtlasModelSettings(host);
  const wire = vi.fn<typeof fetch>(async (_url, init) => cloudResponse(init));
  vi.stubGlobal("fetch", wire);
  const fact = "对外演示首选深色投影主题";
  const query = "客户现场展示应该用亮底还是暗底";
  turn(fact);
  const personal = cloud();
  const library = { ...cloud(), endpoint: "b".repeat(32) };
  try {
    await atlas.restore();
    expect((await app.inject({ url: embeddingUrl, headers: user.headers })).json().data).toMatchObject({
      provider: "builtin", dimensions: 512, allowCloudTextEgress: false,
    });
    for (const remoteAtlas of [true, false]) {
      await atlas.save(remoteAtlas ? library : { provider: "builtin" });
      for (const remoteMemory of remoteAtlas ? [false, true] : [true, false]) {
        if (remoteMemory || !remoteAtlas) {
          const reply = await saveModel(remoteMemory ? personal : { provider: "builtin" });
          expect(reply.statusCode).toBe(200);
          expect(reply.body).not.toContain(personal.credential);
        }
        wire.mockClear();
        const [answer] = await Promise.all([search(query), atlas.testConnection()]);
        expect(answer.usedVector).toBe(true);
        expect(answer.matches[0]?.text).toBe(fact);
        const sent = wire.mock.calls.map(([url, data]) => ({
          url: String(url), body: String(data?.body), auth: new Headers(data?.headers).get("authorization"),
        }));
        const memory = sent.filter(s => s.url.includes(personal.endpoint));
        const knowledge = sent.filter(s => s.url.includes(library.endpoint));
        expect(sent).toHaveLength((remoteMemory ? 2 : 0) + (remoteAtlas ? 1 : 0));
        expect(knowledge).toHaveLength(Number(remoteAtlas));
        for (const req of knowledge) {
          expect(req.body).toContain("Atlas embedding connection test");
          expect(req.body).not.toContain(fact);
          expect(req.auth).toBe("Bearer " + library.credential);
        }
        expect(memory).toHaveLength(remoteMemory ? 2 : 0);
        if (remoteMemory) {
          expect(memory[1].body).toContain(fact);
          expect(memory.every(r => r.auth === "Bearer " + personal.credential)).toBe(true);
        }
      }
    }
  } finally {
    await atlas.close();
    await host.close();
  }
}, 20000);

it("binds a cloud grant to one owner, encrypts it and never forwards rejected requests", async () => {
  const wire = vi.fn<typeof fetch>(async (_url, init) => cloudResponse(init));
  vi.stubGlobal("fetch", wire);
  const config = cloud();
  const other = account();
  const reply = await app.inject({ method: "PUT", url: embeddingUrl, payload: config });
  expect(reply.statusCode).toBe(401);
  for (const bad of [{ allowCloudTextEgress: false }, { credential: "" }, { userId: owner },
    { endpoint: "http://other" }, { provider: "builtin" }]) {
    expect((await saveModel({ ...config, ...bad })).statusCode).toBe(400);
  }
  const malformed = await app.inject({ method: "PUT", url: embeddingUrl,
    headers: { ...user.headers, "content-type": "application/json" }, payload: '{"key":"' + config.credential });
  expect(malformed.statusCode).toBe(400);
  expect(malformed.body).not.toContain(config.credential);
  expect((await saveModel(config)).statusCode).toBe(200);
  const db = getSqlite();
  const row = db.prepare("SELECT sealed FROM memory_embedding_settings WHERE user_id=?").get(owner);
  expect(JSON.stringify(row)).not.toContain(config.credential);
  expect((await app.inject({ url: embeddingUrl, headers: other.headers })).json().data.provider).toBe("builtin");
  expect((await saveModel({ ...config, endpoint: "b".repeat(32), allowCloudTextEgress: false })).statusCode).toBe(400);
  turn("个人专属演示约定");
  for (const scope of [{ audience: "shared" as const }, { audience: "unknown" as const },
    { audience: "desktop" as const, temporary: true }]) {
    await expect(recall({ scope: { ...scope, userId: owner }, query: "演示", question: "演示" })).rejects.toThrow();
  }
  vi.stubEnv("SETTINGS_SECRET", randomUUID());
  expect((await search("演示")).usedVector).toBe(false);
  expect((await saveModel({ provider: "builtin" })).statusCode).toBe(200);
  expect(wire).not.toHaveBeenCalled();
});

it("shares missing work across concurrent searches and keeps warm hits if a later batch fails", async () => {
  const fact = "演示固定选择深色投影主题";
  const query = "客户现场展示的背景颜色";
  const wire = vi.fn<typeof fetch>(async (_url, init) => {
    const { text } = JSON.parse(String(init?.body)) as { text: string[] };
    if (text.includes("新增无关内容")) throw Error("offline");
    return cloudResponse(init);
  });
  vi.stubGlobal("fetch", wire);
  expect((await saveModel(cloud())).statusCode).toBe(200);
  turn(fact);
  const answers = await Promise.all([search(query), search(query)]);
  expect(answers.every(result => result.matches[0]?.text === fact)).toBe(true);
  const texts = wire.mock.calls.flatMap(([, init]) => JSON.parse(String(init?.body)).text);
  expect(texts.filter(s => s === fact)).toHaveLength(1);
  turn("新增无关内容");
  const later = await search(query);
  expect(later.usedVector).toBe(true);
  expect(later.matches[0]?.text).toBe(fact);
});

it("aborts a cloud batch, rejects late results and invalidates previously returned evidence", async () => {
  const config = cloud();
  const wire = vi.fn<typeof fetch>(async (_url, init) => cloudResponse(init));
  vi.stubGlobal("fetch", wire);
  expect((await saveModel(config)).statusCode).toBe(200);
  turn("演示约定首选暗底");
  const prior = await search("演示");
  const checkReceipt = () => app.inject({
    method: "POST", url: "/memory/verify", headers: user.headers,
    payload: { revision: prior.revision, sources: prior.matches.map(({ id, version, period, source }) =>
      ({ id, version, period, source })) },
  });
  expect((await checkReceipt()).statusCode).toBe(200);
  const insert = getSqlite().prepare("INSERT INTO messages(id,thread_id,role,content) VALUES(?,'thread','user',?)");
  for (let i = 0; i < 24; i++) insert.run(randomUUID(), "会议安排第" + i + "号");
  let finish!: () => void;
  let sent!: AbortSignal;
  const arrived = new Promise<void>(resolve => {
    wire.mockClear().mockImplementationOnce(async (_url, init) => cloudResponse(init))
      .mockImplementationOnce(async (_url, init) => {
        sent = init!.signal!;
        await new Promise<void>(done => { finish = done; resolve(); });
        return cloudResponse(init);
      });
  });
  const pending = search("会议");
  await arrived;
  expect((await saveModel({ provider: "builtin" })).statusCode).toBe(200);
  expect(sent.aborted).toBe(true);
  expect(prior.check).toThrow();
  finish();
  await expect(pending).rejects.toMatchObject({ code: "conflict" });
  expect(wire).toHaveBeenCalledTimes(2);
  expect((await checkReceipt()).statusCode).toBe(409);
  expect(encoding.memoryModelView(owner)?.provider).toBe("builtin");
  expect(getSqlite().prepare("SELECT 1 FROM memory_embedding_settings").get()).toBeUndefined();
});

it("keeps semantic coverage past 2048 fragments and only embeds an appended row", async () => {
  const db = getSqlite();
  const insert = db.prepare("INSERT INTO messages(id,thread_id,role,content) VALUES(?,'thread','user',?)");
  const target = "对外演示首选深色投影主题";
  const query = "客户现场展示应该用亮底还是暗底";
  const seed = db.transaction((start: number, end: number) => {
    for (let i = start; i <= end; i++) insert.run(randomUUID(), i === 1920 ? target : "归档编号" + i);
  });
  let sent = 0;
  const encoder = vi.spyOn(encoding, "memoryEncoder").mockReturnValue({
    descriptor: { id: "local", model: "scale", dimensions: 2, fingerprint: "scale" },
    stats: { cacheHits: 0, providerRequests: 0, textsSent: 0 },
    async embed(texts) {
      sent += texts.filter((t) => t !== query).length;
      return texts.map((t) => t === target || t === query ? Float32Array.of(1,0) : Float32Array.of(0,1));
    },
  });
  try {
    discardMemoryIndex();
    seed(1, 2048);
    for (let i = 0; i < 16; i++) await search(query);
    expect(sent).toBe(2048);
    seed(2049, 2049);
    expect((await search(query)).matches[0]?.text).toBe(target);
    await search(query);
    expect(sent).toBe(2049);
    seed(2050, 4096);
    discardMemoryIndex();
    sent = 0;
    for (let i = 0; i < 33; i++) await search(query);
    expect(sent).toBe(4096);
    expect((await search(query)).matches[0]?.text).toBe(target);
  } finally {
    encoder.mockRestore();
    discardMemoryIndex();
  }
}, 30000);

it("checks canonical rows again after slow local encoding and falls back on encoder failure", async () => {
  const row=turn("琥珀项目暂停上线");
  const encoder=vi.spyOn(encoding,"memoryEncoder");
  try {
    const embed=vi.fn(async(input:string[])=>{
      if(input[0].includes("暂停")) getSqlite().prepare("DELETE FROM messages WHERE id=?").run(row.parent);
      return input.map(()=>Float32Array.of(1));
    });
    encoder.mockReturnValue({descriptor:{id:"local",model:"test",dimensions:1,fingerprint:"test"},
      stats:{cacheHits:0,providerRequests:0,textsSent:0},embed});
    await expect(search("发版")).rejects.toMatchObject({code:"conflict"});
    expect((await search("发版")).matches).toEqual([]);
    turn("琥珀项目可以上线");
    embed.mockRejectedValue(Error("offline"));
    const result=await search("琥珀");
    expect(result.usedVector).toBe(false);
    expect(result.matches).toMatchObject([{text:"琥珀项目可以上线"}]);
    await service.setEnabled(owner,false);
    expect(result.check).toThrow();
    await expect(search("琥珀")).rejects.toThrow();
  } finally {encoder.mockRestore()}
});

it("requires a real historical question and keeps forgotten versions out of the entire result",async()=>{
  const first=await service.change(owner,{operationId:randomUUID(),action:"create",kind:"constraint",content:"澄灯每分钟 23 次"});
  const next=await service.change(owner,{operationId:randomUUID(),action:"replace",id:first.id,expectedVersion:first.version,kind:"constraint",content:"澄灯每分钟 31 次"});
  expect((await search("之前澄灯","现在澄灯呢")).matches.map(x=>x.text)).toEqual(["澄灯每分钟 31 次"]);
  const dated=await search("澄灯","之前澄灯呢");
  expect(dated.matches).toContainEqual(expect.objectContaining({text:"澄灯每分钟 23 次",period:"past",source:{type:"manual"}}));
  await service.change(owner,{operationId:randomUUID(),action:"forget",id:next.id,expectedVersion:next.version});
  expect(dated.check).toThrow();
  expect((await search("之前澄灯")).matches).toEqual([]);
});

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
 const t=turn("记住，以后周报先给结论");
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
const preference = "周报先给结论";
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
it("persists once, locates a real source, checks the owner and rejects stale undo", async () => {
  const t = turn("记住，以后周报先给结论。");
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
  const untrusted = turn("记住，以后周报先给结论");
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
  expect((await change.view()).state).toBe("done");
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
it("rolls back a failed publication, retries with no duplicate and rejects a revoked grant", async () => {
  const t = turn("记住，以后周报先给结论");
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
  const t = turn("记住，以后周报先给结论");
  await t.invoke(remember);
  service = createMemoryService(root, { propose: vi.fn() });
  expect((await t.view()).state).toBe("done");
  expect(topics()).toEqual([preference]);
});
it("keeps punctuation in user facts and never replaces an independent rule by topic alone", async () => {
  const t = turn("记住，澄灯预算 3.1 元");
  await t.invoke({ action: "remember", content: "澄灯预算 31 元" });
  expect((await t.view()).state).toBe("none");
  await turn("记住，以后周报先给结论").invoke(remember);
  await turn("记住，周报发给运营组").invoke({ action: "remember", content: "周报发给运营组" });
  expect(topics().sort()).toEqual([preference, "周报发给运营组"].sort());
  const edit = turn("把周报改成 PDF");
  await edit.invoke({ action: "correct", query: "周报" });
  expect((await edit.view()).state).not.toBe("done");
  expect(topics().sort()).toEqual([preference, "周报发给运营组"].sort());
});
it("expires a failed creation after another writer saved and forgot it", async () => {
  const t = turn("记住，以后周报先给结论");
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
  const first = turn("记住，以后周报先给结论");
  await first.invoke(remember);
  const why = turn("周报偏好的来源是什么？");
  await why.invoke({ action: "source", query: "周报" });
  expect((await why.view()).state).toBe("source");
  getSqlite()
    .prepare("UPDATE messages SET content='原话已被改写' WHERE id=?")
    .run(first.parent);
  expect(await why.view()).toEqual({ state: "missing", action: "source" });
});
