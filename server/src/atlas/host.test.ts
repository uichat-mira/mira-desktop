import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { openAtlas, type AtlasRuntime } from "@ui-chat-mira/atlas";
import { AtlasHost, atlasDatabasePath } from "./host.js";
import { BarrierProvider, DeterministicTestProvider, FlakyProvider } from "../../../packages/atlas/test/support/providers.ts";

const exec = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../../../.test-artifact/atlas-host");
const cleanup: Array<() => void | Promise<void>> = [];
const fixture = () => {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(path.join(root, "case-"));
  const errors: string[] = [];
  const dbPath = atlasDatabasePath(dir);
  cleanup.unshift(() => rmSync(dir, { recursive: true, force: true }));
  const makeHost = () => {
    const host = new AtlasHost(dbPath, (code) => errors.push(code));
    cleanup.unshift(() => host.close());
    return host;
  };
  return { dbPath, errors, makeHost };
};

const seed = (r: AtlasRuntime) => {
  r.manager.createCollection({ id: "c", name: "Synthetic" });
  return r.manager.importDocument({
    id: "d", collectionId: "c", title: "Synthetic", mediaType: "text/plain",
    content: "蓝鲸计划恢复第一版",
  });
};

afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

describe("Atlas host: real SQLite and native Durable", () => {
  it("opens management-only without inheriting environment provider; binds explicit provider and drives same database", async () => {
    const { dbPath, errors, makeHost } = fixture();
    const host = makeHost();
    const old = process.env.ATLAS_EMBED_PROVIDER;
    process.env.ATLAS_EMBED_PROVIDER = "invalid-ambient-provider";
    try { host.start(); } finally {
      if (old === undefined) delete process.env.ATLAS_EMBED_PROVIDER;
      else process.env.ATLAS_EMBED_PROVIDER = old;
    }
    const source = await host.mutate(seed);
    expect(source.job).toBeNull();
    await host.idle();
    expect(await host.access(r => r.manager.listJobs())).toHaveLength(0);
    await expect(host.access(r => r.reader.search({ query: "蓝鲸" }))).rejects.toMatchObject({ code: "EMBEDDING_NOT_CONFIGURED" });
    const provider = new DeterministicTestProvider();
    await host.bindProvider(provider, true);
    await host.idle();
    const observer = openAtlas({ dbPath, provider: new DeterministicTestProvider() });
    try {
      expect(observer.store.getActiveGeneration()?.documentVersions.d).toBe(1);
      const hit = (await observer.reader.search({ query: "蓝鲸计划恢复" })).results[0];
      expect(hit.documentId).toBe("d");
      expect((await observer.manager.inspectJobs("succeeded"))[0].nativeTask?.outcome).toBe("completed");
    } finally { observer.close(); }
    expect(errors).toEqual([]);
  }, 20000);

  it("drains a newer source intent after old publication is fenced; graceful exit does not cancel", async () => {
    const { dbPath, errors, makeHost } = fixture();
    const host = makeHost();
    const barrier = new BarrierProvider(new DeterministicTestProvider());
    cleanup.unshift(() => barrier.release());
    host.start(barrier);
    await host.mutate(seed);
    await host.idle();
    barrier.block();
    await host.mutate(r => r.manager.editDocument("d", { content: "第一轮编辑：蓝鲸计划十天" }));
    await barrier.entered;
    await host.mutate(r => r.manager.editDocument("d", { content: "第二轮编辑：蓝鲸计划二十天" }));
    barrier.release();
    await host.idle();
    expect(await host.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(3);
    expect(errors).toEqual([]);
    // A different barrier establishes a truly active operation at shutdown.
    const next = new BarrierProvider(new DeterministicTestProvider());
    cleanup.unshift(() => next.release());
    await host.bindProvider(next, false);
    await host.idle();
    next.block();
    await host.mutate(r => r.manager.editDocument("d", { content: "关闭前最后一次编辑" }));
    await next.entered;
    let closed = false;
    const closing = host.close().then(() => { closed = true; });
    await expect(host.access(r => r.manager.listJobs())).rejects.toMatchObject({ code: "CONFLICT" });
    expect(closed).toBe(false);
    next.release();
    await closing;
    const observer = openAtlas({ dbPath, provider: null });
    try {
      expect(observer.store.getActiveGeneration()?.documentVersions.d).toBe(4);
      expect(observer.manager.listJobs("failed").some(j => j.failureCode === "CANCELLED")).toBe(false);
    } finally { observer.close(); }
  }, 20000);

  it("does not resurrect user cancellation on restart; explicit retry produces a new native attempt", async () => {
    const { errors, makeHost } = fixture();
    const host = makeHost();
    const barrier = new BarrierProvider(new DeterministicTestProvider());
    cleanup.unshift(() => barrier.release());
    host.start(barrier);
    await host.mutate(seed);
    await host.idle();
    barrier.block();
    await host.mutate(r => r.manager.editDocument("d", { content: "取消测试版本" }));
    await barrier.entered;
    await host.cancelIndex();
    barrier.release();
    const failed = await host.access(async r => (await r.manager.inspectJobs("failed"))[0]);
    expect(failed.failureCode).toBe("CANCELLED");
    expect(failed.nativeTask?.outcome).toBe("aborted");
    await host.close();
    const reopened = makeHost();
    reopened.start(new DeterministicTestProvider());
    await reopened.idle();
    expect(await reopened.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(1);
    expect(await reopened.access(r => r.manager.listJobs("failed"))).toHaveLength(1);
    await reopened.mutate(r => r.manager.retryJob(failed.id));
    await reopened.idle();
    expect(await reopened.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(2);
    const retried = await reopened.access(async r => (await r.manager.inspectJobs("succeeded")).find(j => j.id === failed.id));
    expect(retried?.attempt).toBe(2);
    expect(retried?.nativeTask?.id).not.toBe(failed.nativeTask?.id);
    expect(errors).toEqual(["CANCELLED"]);
  }, 20000);

  it("stops on provider failure and resumes only after explicit retry", async () => {
    const { errors, makeHost } = fixture();
    const host = makeHost();
    host.start(new FlakyProvider(new DeterministicTestProvider()));
    await host.mutate(seed);
    await host.idle();
    const failed = await host.access(r => r.manager.listJobs("failed")[0]);
    expect(failed.failureCode).toBe("EMBEDDING_FAILED");
    expect(errors).toEqual(["EMBEDDING_FAILED"]);
    expect(host.lastDriverFailure).toBe("EMBEDDING_FAILED");
    await host.mutate(r => r.manager.retryJob(failed.id));
    await host.idle();
    expect(await host.access(r => r.store.getActiveGeneration()?.documentVersions.d)).toBe(1);
  }, 20000);

  it("keeps one database and does not reuse a previous provider after explicit unbind", async () => {
    const { makeHost } = fixture();
    const host = makeHost();
    const provider = new DeterministicTestProvider();
    host.start(provider);
    await host.mutate(seed);
    await host.idle();
    const calls = provider.stats.providerRequests;
    await host.bindProvider(null, false);
    await host.mutate(r => r.manager.editDocument("d", { content: "未授权模型时编辑原文" }));
    await host.idle();
    expect(provider.stats.providerRequests).toBe(calls);
    expect(await host.access(r => r.manager.documentVersions("d"))).toHaveLength(2);
    await expect(host.access(r => r.reader.search({ query: "蓝鲸" }))).rejects.toMatchObject({ code: "EMBEDDING_NOT_CONFIGURED" });
  }, 20000);

  it("reports contention without taking over an existing native writer", async () => {
    const { dbPath, makeHost, errors } = fixture();
    const directProvider = new BarrierProvider(new DeterministicTestProvider());
    const direct = openAtlas({ dbPath, provider: directProvider });
    directProvider.block();
    seed(direct);
    const current = direct.manager.runNextJob();
    try {
      await directProvider.entered;
      const host = makeHost();
      host.start(new DeterministicTestProvider());
      await host.idle();
      expect(host.lastDriverFailure).toBe("CONFLICT");
      expect(errors).toEqual(["CONFLICT"]);
      directProvider.release();
      await current;
      host.wake();
      await host.idle();
      expect(host.lastDriverFailure).toBeNull();
      expect(await host.access(r => r.manager.listJobs("succeeded"))).toHaveLength(1);
    } finally {
      directProvider.release();
      await current.catch(() => {});
      direct.close();
    }
  }, 20000);

  it("reopens and completes a native task interrupted in a separate process", async () => {
    const { dbPath, makeHost, errors } = fixture();
    const direct = openAtlas({ dbPath, provider: new DeterministicTestProvider() });
    const request = seed(direct).job!;
    direct.close();
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("ATLAS_")));
    const crash = path.resolve(import.meta.dirname, "../../../packages/atlas/test/support/native-crash.ts");
    await expect(exec(process.execPath, [crash, dbPath, "embedding"], { env, timeout: 15000 })).rejects.toMatchObject({ code: 73 });
    const host = makeHost();
    host.start(new DeterministicTestProvider());
    await host.idle();
    const jobs = await host.access(r => r.manager.inspectJobs());
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(request.id);
    expect(jobs[0].attempt).toBe(1);
    expect(jobs[0].status).toBe("succeeded");
    expect(jobs[0].nativeTask?.outcome).toBe("completed");
    expect(errors).toEqual([]);
  }, 30000);

  it("recovers the same native task after terminating a worker mid-batch", async () => {
    const { dbPath, makeHost, errors } = fixture();
    const provider = new DeterministicTestProvider();
    const direct = openAtlas({ dbPath, provider });
    const request = seed(direct).job!;
    const worker = new Worker(new URL("./index-worker.ts", import.meta.url), {
      workerData: { dbPath, descriptor: provider.descriptor, cancelled: new Int32Array(new SharedArrayBuffer(4)) },
      env: {}, execArgv: [],
    });
    let taskId: number | null;
    try {
      const [batch] = await once(worker, "message");
      expect(batch.kind).toBe("embed");
      taskId = direct.store.getJob(request.id)!.nativeTaskId;
      expect(taskId).toBeTruthy();
    } finally {
      await worker.terminate();
      direct.close();
    }
    const host = makeHost();
    host.start(provider);
    await host.idle();
    expect(await host.access(r => r.store.getJob(request.id))).toMatchObject({
      status: "succeeded", nativeTaskId: taskId, attempt: 1,
    });
    expect(errors).toEqual([]);
  }, 20000);

  it("keeps reads available and rejects competing writes while the writer is occupied", async () => {
    const { dbPath, makeHost } = fixture();
    const host = makeHost();
    host.start(null);
    await host.mutate(seed);
    const writer = openAtlas({dbPath,provider:null});
    writer.database.db.exec("BEGIN IMMEDIATE");
    try {
      expect(await host.access(r => r.reader.read({documentId:"d"}).document.contentVersion)).toBe(1);
      await expect(host.mutate(r => r.manager.editDocument("d",{content:"blocked"})))
        .rejects.toMatchObject({code:"CONFLICT"});
    } finally {
      writer.database.db.exec("ROLLBACK");
      writer.close();
    }
    await host.mutate(r => r.manager.editDocument("d",{content:"success"}));
  });
});
