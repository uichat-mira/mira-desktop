import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { getSqlite } from "@/db";
import type { MemoryService } from "@/memory/memory.service";
import { account, closeMemoryRoutes, openMemoryRoutes, seedTurn } from "@/test-support/memory-routes";
import { recall, discardMemoryIndex } from "@/memory/recall";
import * as encoding from "@/memory/retrieval/model";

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
  ({ app, root, owner, user, service } = await openMemoryRoutes("retrieval"));
});
afterEach(() => closeMemoryRoutes(app, root));

const turn = (content: string) => seedTurn(owner, service, content);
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
