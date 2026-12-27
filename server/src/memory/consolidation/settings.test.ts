import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConsolidationChange, ConsolidationFrequency, ConsolidationView } from "@ui-chat-mira/core";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { bindScheduleSession } from "@/schedules/session";
import { fixtureLanguageModelProvider, fixtureMainModel } from "@/test-support/language-model-fixture";
import { account, closeMemoryRoutes, openMemoryRoutes, openMemoryService } from "@/test-support/memory-routes";
import { saveMemoryModel } from "../retrieval/model";
import { openMaintenance } from "@/agent/durable-runtime/maintenance";
import { authorizeConsolidation, currentConsolidationBatch } from "./authority";

let f: Awaited<ReturnType<typeof openMemoryRoutes>>;
let unbind: () => void;
const network = vi.fn(() => { throw Error("Settings must never call a provider"); });
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return f.service; } }));

const url = "/memory/consolidation";
const read = async (): Promise<ConsolidationView> => {
  const reply = await f.app.inject({ url, headers: f.user.headers });
  expect(reply.statusCode).toBe(200);
  return reply.json().data;
};
const save = (payload: object, user = f.user) =>
  f.app.inject({ method: "PUT", url, headers: user.headers, payload });
const enable = (view: ConsolidationView, frequency: ConsolidationFrequency = view.frequency) => ({
  revision: view.revision, enabled: true, model: view.model, frequency,
  consent: {
    newDesktopMessages: true, currentMemories: true,
    generationRevision: view.generation!.revision,
    ...(view.embedding?.provider !== "builtin" && { cloudEmbeddingRevision: view.embedding?.revision }),
  },
}) satisfies ConsolidationChange;

beforeEach(async () => {
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubGlobal("fetch", network.mockClear());
  f = await openMemoryRoutes("consolidation");
  initializeScheduleDatabase();
  unbind = bindScheduleSession(getSqlite(), f.user.login);
  fixtureMainModel(f.owner, "https://relay.example.test/v1", "main-model");
});
afterEach(async () => {
  unbind();
  await closeMemoryRoutes(f.app, f.root);
  expect(network).not.toHaveBeenCalled();
});

it("preserves the user's single-turn choice and invalidates grants across each off/on cycle", async () => {
  const { service, owner } = f;
  const initial = await read();
  expect(initial).toMatchObject({ enabled: false, status: "learning-off", model: null, frequency: { mode: "idle" } });
  expect((await save(enable(initial))).statusCode).toBe(409);
  await service.setAutoRemember(owner, true);
  for (const mode of ["consolidation", "learning", "memory"] as const) {
    const off = await read();
    expect(off).toMatchObject({ enabled: false, status: "off" });
    expect((await save(enable(off))).statusCode).toBe(200);
    const batch = authorizeConsolidation(owner);
    const current = await read();
    if (mode === "consolidation") {
      expect((await save({ enabled: false, revision: current.revision })).statusCode).toBe(200);
      expect((await service.getOverview(owner)).autoRemember).toBe(true);
    } else if (mode === "learning") {
      await service.setAutoRemember(owner, false);
      expect((await read()).status).toBe("learning-off");
      await service.setAutoRemember(owner, true);
    } else {
      await service.setEnabled(owner, false);
      expect((await read()).status).toBe("memory-off");
      await service.change(owner, { operationId: randomUUID(), action: "create", kind: "fact", content: "手工登记依旧可用" });
      await service.setEnabled(owner, true);
    }
    expect(() => authorizeConsolidation(owner, batch)).toThrow();
    expect((await save(enable(current))).statusCode).toBe(409);
    expect((await save(enable(await read()))).statusCode).toBe(200);
    expect(authorizeConsolidation(owner).epoch).not.toBe(batch.epoch);
    expect(() => authorizeConsolidation(owner, batch)).toThrow();
    await save({ enabled: false, revision: (await read()).revision });
  }
});

it("persists every frequency, separating consent from a batch and from the fact barrier", async () => {
  const { owner, user } = f;
  await f.service.setAutoRemember(owner, true);
  expect((await save(enable(await read()))).statusCode).toBe(200);
  const original = authorizeConsolidation(owner);
  for (const frequency of [
    { mode: "after-turn" }, { mode: "interval", minutes: 35 },
    { mode: "daily", time: "22:20" }, { mode: "manual" }, { mode: "idle" },
  ] as const) {
    const before = authorizeConsolidation(owner);
    const command = enable(await read(), frequency);
    const attempts = await Promise.all([save(command), save(command)]);
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200, 409]);
    unbind();
    resetDatabaseClients();
    unbind = bindScheduleSession(getSqlite(), user.login);
    f.service = openMemoryService(f.root);
    expect(await read()).toMatchObject({ frequency, enabled: true, status: "ready" });
    expect(authorizeConsolidation(owner).epoch).toBe(original.epoch);
    expect(() => authorizeConsolidation(owner, before)).toThrow();
  }
  const active = authorizeConsolidation(owner);
  const created = await f.service.change(owner, {
    action: "create", kind: "fact", content: "无关事实的初版", operationId: randomUUID(),
  });
  expect(() => authorizeConsolidation(owner, active)).toThrow();
  const afterCreate = authorizeConsolidation(owner);
  await f.service.change(owner, {
    action: "replace", kind: "fact", id: created.id, expectedVersion: 1, content: "更正后的无关事实", operationId: randomUUID(),
  });
  expect(() => authorizeConsolidation(owner, afterCreate)).toThrow();
  expect(authorizeConsolidation(owner).epoch).toBe(original.epoch);
});

it("rejects foreign, stale and forged settings, and checks the live login on a batch", async () => {
  await f.service.setAutoRemember(f.owner, true);
  const command = enable(await read());
  const other = account();
  expect((await f.app.inject({ url })).statusCode).toBe(401);
  for (const extra of [
    { userId: other.login.owner }, { content: "不可由客户端指定" }, { messages: [] }, { consent: {} },
    { consent: { ...command.consent, currentMemories: false } },
    { consent: { ...command.consent, newDesktopMessages: false } },
    { frequency: { mode: "daily", time: "24:60" } }, { frequency: { mode: "manual", limit: 3 } },
    { frequency: { mode: "interval", minutes: 0 } }, { apiKey: "never-echo" },
  ]) {
    const response = await save({ ...command, ...extra });
    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain("never-echo");
  }
  expect((await save(command, other)).statusCode).toBe(409);
  expect((await save(command)).statusCode).toBe(200);
  const batch = authorizeConsolidation(f.owner);
  unbind();
  expect(() => authorizeConsolidation(f.owner, batch)).toThrow();
  unbind = bindScheduleSession(getSqlite(), other.login);
  expect(() => authorizeConsolidation(f.owner, batch)).toThrow();
  expect((await save(enable(await read()))).statusCode).toBe(403);
  unbind();
  unbind = bindScheduleSession(getSqlite(), f.user.login);
  expect(() => authorizeConsolidation(f.owner, batch)).toThrow();
  expect(authorizeConsolidation(f.owner).proof).not.toBe(batch.proof);
});

it("rejects a parked Pi batch after disabling and reauthorizing the same targets", async () => {
  const { owner, root } = f;
  await f.service.setAutoRemember(owner, true);
  expect((await save(enable(await read()))).statusCode).toBe(200);
  const batch = authorizeConsolidation(owner);
  const run = vi.fn(async () => {});
  const input = {
    storageRoot: root, userId: owner, batchId: randomUUID(), dueAt: Date.now() + 60_000,
    grant: batch.revision, run,
    authorized: (revision: string) => revision === batch.revision && currentConsolidationBatch(batch),
  };
  const parked = await openMaintenance(input);
  try {
    await vi.waitFor(async () => expect((await parked.inspect())?.state.status).toBe("sleeping"));
  } finally {
    await parked.close();
  }
  expect((await save({ enabled: false, revision: (await read()).revision })).statusCode).toBe(200);
  expect((await save(enable(await read()))).statusCode).toBe(200);
  expect(currentConsolidationBatch(batch)).toBe(false);
  const recovered = await openMaintenance(input);
  try {
    expect(await recovered.wait()).toBe("aborted");
    expect(run).not.toHaveBeenCalled();
  } finally {
    await recovered.close();
  }
});

it("cannot reuse an old batch after changing the main model away and back", async () => {
  const { owner } = f;
  await f.service.setAutoRemember(owner, true);
  const initial = await read();
  expect((await save(enable(initial))).statusCode).toBe(200);
  const current = authorizeConsolidation(owner);
  const main = agentLanguageModelBindings.get(owner).main;
  const provider = fixtureLanguageModelProvider(owner, "https://other.example.test/v1", ["other"]);
  agentLanguageModelBindings.set(owner, "main", { binding: { providerId: provider.id, modelId: "other" } });
  agentLanguageModelBindings.set(owner, "main", { binding: main });
  expect(() => authorizeConsolidation(owner, current)).toThrow();
  expect((await read()).status).toBe("authorization-required");
});

it("revokes an independent model if removed and reintroduced, without affecting other models", async () => {
  const { owner } = f;
  await f.service.setAutoRemember(owner, true);
  const provider = fixtureLanguageModelProvider(owner, "https://second.example.test/v1", ["two", "spare"]);
  const model = { providerId: provider.id, modelId: "two" };
  const preview = await f.app.inject({
    method: "POST", url: url + "/preview", headers: f.user.headers, payload: { model },
  });
  expect((await save(enable({ ...await read(), ...preview.json().data, model }))).statusCode).toBe(200);
  const batch = authorizeConsolidation(owner);
  const changeCatalog = (ids: string[]) => languageModelProviders.update(owner, provider.id, {
    name: provider.name, endpoint: provider.endpoint, protocol: provider.protocol,
    models: ids.map(id => ({ id, name: id })),
  });
  changeCatalog(["two"]);
  expect(authorizeConsolidation(owner, batch)).toEqual(batch);
  changeCatalog(["spare"]);
  changeCatalog(["two", "spare"]);
  expect(() => authorizeConsolidation(owner, batch)).toThrow();
  expect((await read()).status).toBe("authorization-required");
});

it("pauses on changed destinations and requires separate background cloud consent", async () => {
  const { owner } = f;
  await f.service.setAutoRemember(owner, true);
  const original = await read();
  expect(JSON.stringify(original)).not.toContain("fixture-only");
  expect((await save(enable(original))).statusCode).toBe(200);
  const batch = authorizeConsolidation(owner);
  const provider = fixtureLanguageModelProvider(owner, "https://second.example.test/v1", ["two"]);
  const binding = { providerId: provider.id, modelId: "two" };
  agentLanguageModelBindings.set(owner, "main", { binding });
  expect((await read()).status).toBe("authorization-required");
  expect(() => authorizeConsolidation(owner, batch)).toThrow();
  const preview = await f.app.inject({
    method: "POST", url: url + "/preview", headers: f.user.headers, payload: { model: binding },
  });
  expect(preview.statusCode).toBe(200);
  expect(preview.body).not.toContain("fixture-only");
  const view = { ...await read(), ...preview.json().data, model: binding };
  expect((await save(enable(view))).statusCode).toBe(200);
  agentLanguageModelBindings.set(owner, "main", { binding: null });
  expect(await read()).toMatchObject({ model: binding, status: "ready" });
  const independent = authorizeConsolidation(owner);
  const credential = randomUUID();
  saveMemoryModel(owner, {
    provider: "cloudflare", endpoint: "a".repeat(32), model: "@cf/baai/bge-m3",
    dimensions: 1024, credential, allowCloudTextEgress: true,
  });
  const cloud = await read();
  expect(cloud.status).toBe("authorization-required");
  expect(JSON.stringify(cloud)).not.toContain(credential);
  expect(() => authorizeConsolidation(owner, independent)).toThrow();
  saveMemoryModel(owner, { provider: "builtin" });
  expect(() => authorizeConsolidation(owner, independent)).toThrow();
  saveMemoryModel(owner, {
    provider: "cloudflare", endpoint: "a".repeat(32), model: "@cf/baai/bge-m3",
    dimensions: 1024, credential, allowCloudTextEgress: true,
  });
  expect((await save(enable(cloud))).statusCode).toBe(409);
  const change = enable(await read());
  expect((await save({ ...change, consent: { ...change.consent, cloudEmbeddingRevision: undefined } })).statusCode).toBe(409);
  expect((await save(change)).statusCode).toBe(200);
  const granted = authorizeConsolidation(owner);
  expect(authorizeConsolidation(owner, granted)).toEqual(granted);
  saveMemoryModel(owner, { provider: "builtin" });
  expect(() => authorizeConsolidation(owner, granted)).toThrow();
  expect((await read()).status).toBe("authorization-required");
});
