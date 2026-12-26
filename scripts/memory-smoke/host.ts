import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeAuthDatabase, createLocalLoginAccessToken } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { userRepository } from "@/db/repositories/user.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { agentRunStore, configureAgentRunPersistence } from "@/agent/run-store";
import { FileMemoryTurnLedger } from "@/memory/file-memory-turn-ledger";
import { MemoryService } from "@/memory/memory.service";
import { VersionedMemoryRepository } from "@/memory/versioned-memory.repository";
import { sendRouteError } from "@/utils/route-errors";
import memory from "@/routes/memory";
let service: MemoryService;
vi.mock("@/memory/runtime.js", () => ({
  get memoryService() {
    return service;
  },
}));
const base = process.env.MEMORY_SMOKE_DIR!;
const fixture = path.join(base, "memory");
const quota = "澄灯每分钟 23 次",
  signature = "澄灯每次请求都要签名",
  plan = "澄灯两分钟最多 46 次";
it("checks chat memory receipts from production host in isolated Electron", async () => {
  const app = Fastify();
  const receipts: any[] = [];
  console.log("run-path", base);
  expect(base === path.join(__dirname, "profile")).toBeTruthy();
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  const user = userRepository.create({
    username: randomUUID(),
    passwordHash: "x",
    role: "user",
    isActive: true,
  });
  const userId = user.id;
  const token = createLocalLoginAccessToken(user);
  service = new MemoryService(
    new VersionedMemoryRepository(fixture),
    {
      propose: async () => {
        throw Error("network forbidden");
      },
    },
    new FileMemoryTurnLedger(fixture),
  );
  configureAgentRunPersistence({
    create: (run) => {
      agentRunRepository.createPersistedRun(run);
    },
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
    complete: agentRunRepository.complete.bind(agentRunRepository),
  });
  try {
    const create = (title: string) => threadService.createThread({ userId, title }).id;
    const add = (threadId: string, role: string, content: string, extra: any = {}) =>
      threadService.createMessage(threadId, userId, {
        id: randomUUID(),
        role,
        content,
        parts: [{ type: "text", text: content }],
        ...extra,
      });
    const source = create("澄灯接口说明");
    const a = add(source, "user", quota + "，" + signature + "。"),
      b = add(source, "assistant", "收到。");
    const c = add(source, "user", "换算两分钟"),
      d = add(source, "assistant", plan);
    const admit = (u: any, r: any) =>
      service.admitConversation(userId, {
        type: "conversation",
        threadId: source,
        userMessageId: u.id,
        assistantMessageId: r.id,
      });
    const [limit] = await service.recordConversation(userId, admit(a, b), [
      { action: "create", operationId: "limit", kind: "constraint", content: quota },
      { action: "create", operationId: "signature", kind: "constraint", content: signature },
    ]);
    await service.recordConversation(userId, admit(c, d), [
      {
        action: "create",
        operationId: "plan",
        kind: "fact",
        content: plan,
        support: [[{ id: limit.id, version: 1 }]],
      },
    ]);

    for (const content of [
      "你更喜欢用深色投影主题做对外演示。",
      "你希望周报先给结论，再列风险和下一步。",
    ])
      await service.change(userId, {
        action: "create",
        kind: "preference",
        content,
        operationId: randomUUID(),
      });
    for (let i = 0; i < 100; i++) add(source, "user", "第" + i + "次记录");
    const { utilityModel } = await import("@/language-models/utility-model");
    const { beforeModelSend } = await import("@/language-models/request-guard");
    // Deterministic evidence selection. Host calculation, expiry, search and
    // citation checks all run normally. A new prompt must fail this fixture.
    const expected = [
      ["两分钟最多能发几次", "current", quota],
      ["两分钟最多能发几次", "current", "澄灯每分钟 31 次"],
      ["之前是每分钟 23 次吗", "past", quota],
      ["澄灯请求还需要签名吗？", "current", signature],
    ];
    vi.spyOn(utilityModel, "generateText").mockImplementation(async (id, messages, options) => {
      const { question, candidates } = JSON.parse(messages[1].content);
      expect(id).toBe(userId);
      expect(candidates).toHaveLength(1);
      expect([question, candidates[0].period, candidates[0].text]).toEqual(expected.shift());
      options[beforeModelSend]?.();
      return JSON.stringify({ ids: [0] });
    });
    const scenes = { source, userMessageId: a.id };
    await app.register((await import("@/routes/thread")).default, { prefix: "/api" });
    app.setErrorHandler(sendRouteError);
    app.addHook("onSend", async (req, res, payload) => {
      if (req.url.startsWith("/api/")) {
        receipts.push([req.method, req.url, res.statusCode]);
      }
      return payload;
    });
    await app.register(memory, { prefix: "/api" });
    const dir = path.join(__dirname, "ui/dist");
    app.get("/", async (_, reply) =>
      reply
        .header(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self'; font-src 'self' data:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:",
        )
        .type("text/html; charset=utf-8")
        .send(fs.readFileSync(path.join(dir, "index.html"))),
    );
    app.get("/assets/:file", async (req, reply) => {
      const name = req.params.file;
      if (!/^[a-zA-Z0-9._-]+$/.test(name) || name.startsWith(".")) return reply.code(404).send();
      const mime = (
        {
          ".css": "text/css",
          ".js": "text/javascript",
          ".woff2": "font/woff2",
          ".ttf": "font/ttf",
          ".png": "image/png",
          ".svg": "image/svg+xml",
        } as any
      )[path.extname(name)];
      return reply
        .type(mime || "application/octet-stream")
        .send(fs.readFileSync(path.join(dir, "assets", name)));
    });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const electron = createRequire(path.resolve(process.cwd(), "../electron/package.json"))(
      "electron",
    );
    const child = spawn(
      electron,
      ["--user-data-dir=" + path.join(base, "renderer"), path.join(__dirname, "e2e.cjs")],
      {
        cwd: base,
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 108000,
        env: {
          HOME: base,
          TMPDIR: base,
          MEMORY_SMOKE_DIR: base,
          PATH: process.env.PATH,
          LANG: "zh_CN.UTF-8",
        },
      },
    );
    child.stdin.end(
      JSON.stringify({
        user: { id: user.id, username: user.username, role: user.role },
        token,
        origin,
        scenes,
      }),
    );
    let output = "";
    child.stdout.on("data", (b) => {
      output += b;
      console.log(String(b).trim());
    });
    child.stderr.on("data", (b) => {
      output += b;
      console.log(String(b).trim().slice(0, 300));
    });
    const exit = await new Promise((resolve, reject) => {
      child.on("close", resolve);
      child.on("error", reject);
    });
    fs.writeFileSync(
      path.join(base, "run.json"),
      JSON.stringify({ exit, receipts, output }, null, 2),
    );
    expect(exit).toBe(0);
    expect(expected).toHaveLength(0);

    resetDatabaseClients();
    initializeThreadDatabase();
    expect(
      receipts.filter(([method, url]) => url.endsWith("/memory/ask")).length,
    ).toBeGreaterThanOrEqual(6);
    expect(
      receipts.every(([method, url]) => method === "GET" || !url.includes("/chat")),
    ).toBeTruthy();
    const stranded = fs.readFileSync(path.join(base, "stranded.txt"), "utf8");
    expect(threadService.getThreadSummaryById(stranded, userId)?.temporary).toBe(true);
    expect(threadService.listThreads({ userId }).map((t) => t.id)).toEqual([source]);
    expect(threadService.listThreads({ userId, status: "archived" }).map((t) => t.id)).toEqual([]);
    expect(
      getSqlite()
        .prepare(
          "SELECT count(*) AS n FROM threads WHERE user_id=? AND temporary=1 AND status='archived'",
        )
        .get(userId),
    ).toMatchObject({ n: 2 });
    expect(
      (await service.getOverview(userId)).records.some((r) => r.content === "周报先写结论和风险"),
    ).toBeTruthy();
    console.log("PASS", base, receipts.length);
  } finally {
    vi.restoreAllMocks();
    configureAgentRunPersistence(undefined);
    agentRunStore.clear();
    resetDatabaseClients();
    await app.close();
  }
}, 140000);
