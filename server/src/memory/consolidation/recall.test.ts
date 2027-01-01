import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSqlite } from "@/db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { bindScheduleSession } from "@/schedules/session";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { openMemoryRoutes, closeMemoryRoutes, seedTurn } from "@/test-support/memory-routes";
import { issueLearningTicket } from "../learning/admission";
import { registerObservation } from "../learning/register";
import { saveMemoryModel } from "../retrieval/model";
import { authorizeConsolidation, consolidationView, saveConsolidation } from "./authority";
import { recallForObservation } from "./recall";

let site: Awaited<ReturnType<typeof openMemoryRoutes>>;
let release: () => void;
let sent: string[];
let afterSend: (() => Promise<void>) | undefined;
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return site.service; } }));

beforeEach(async () => {
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  sent = [];
  afterSend = undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const texts = JSON.parse(String(init.body)).text as string[];
    sent.push(...texts);
    await afterSend?.();
    const data = texts.map(() => [1, ...Array(1023).fill(0)]);
    return Response.json({ success: true, result: { data } });
  });
  site = await openMemoryRoutes("observation-recall");
  const { owner, service, user } = site;
  initializeScheduleDatabase();
  release = bindScheduleSession(getSqlite(), user.login);
  fixtureMainModel(owner, "https://relay.example.test/v1", "main");
  saveMemoryModel(owner, {
    provider: "cloudflare", endpoint: "a".repeat(32), model: "@cf/baai/bge-m3", dimensions: 1024,
    credential: randomUUID(), allowCloudTextEgress: true,
  });
  await service.setAutoRemember(owner, true);
  const view = consolidationView(user.login);
  await saveConsolidation(user.login, {
    revision: view.revision, enabled: true, model: null, frequency: view.frequency,
    consent: { newDesktopMessages: true, currentMemories: true,
      generationRevision: view.generation!.revision, cloudEmbeddingRevision: view.embedding!.revision },
  });
});
afterEach(async () => {
  release();
  await closeMemoryRoutes(site.app, site.root);
});

async function observe(text: string) {
  const { owner, service, user } = site;
  const { target: { runId }, parent, assistant } = seedTurn(owner, service, text);
  const ticket = issueLearningTicket({
    owner, learningEpoch: service.accessState(owner).learningEpoch!, text, id: parent,
    desktopToken: user.headers.authorization.slice(7), fresh: true,
  });
  if (!ticket || typeof ticket === "string") throw Error("Expected an observation grant");
  const db = getSqlite();
  db.prepare("UPDATE messages SET parts_json=? WHERE id=?").run(JSON.stringify([{ type: "text", text }]), parent);
  const outcome = { kind: "run_outcome", status: "answered", id: "outcome:" + runId };
  db.prepare("UPDATE messages SET metadata=?,parts_json=? WHERE id=?").run(
    JSON.stringify({ agent: { runId, runtime: "durable", status: "completed" }, lineage: { parentId: parent } }),
    JSON.stringify([{ type: "data", name: "durable-activity", value: outcome }]), assistant,
  );
  db.prepare(`UPDATE agent_runs SET status='completed',observation_binding=?,
    runtime_input_json=json_set(runtime_input_json,'$.desktopOrigin',json('true')) WHERE id=?`).run(ticket.binding, runId);
  await registerObservation(owner, runId, ticket);
  return parent;
}

it.each(["以后周报附上链接", "以后周报标注日期"])(
  "does not authorize an ambiguous new source or send its text for embedding: %s", text => {
    const { owner, service, user } = site;
    const ticket = issueLearningTicket({
      owner, learningEpoch: service.accessState(owner).learningEpoch!, text, id: randomUUID(),
      desktopToken: user.headers.authorization.slice(7), fresh: true,
    });
    expect(ticket).toBeUndefined();
    expect(sent).toHaveLength(0);
  },
);

it("encodes only live authorized observations and facts, sharing vectors when the query changes", async () => {
  const { owner, service } = site;
  const fact = "周报先给结论";
  const statement = "我喜欢周报附上原始数据链接";
  const extra = "我偏好周报标注日期";
  await service.change(owner, { action: "create", operationId: randomUUID(), kind: "preference", content: fact });
  const obsolete = await service.change(owner, {
    action: "create", operationId: randomUUID(), kind: "fact", content: "橘猫爱吃鱼",
  });
  await service.change(owner, { action: "forget", id: obsolete.id, operationId: randomUUID(), expectedVersion: 1 });
  const unrelated = seedTurn(owner, service, "旧对话原文禁止外发");
  const query = await observe(statement);
  const other = await observe(extra);
  const batch = authorizeConsolidation(owner);
  await expect(recallForObservation(batch, unrelated.parent)).rejects.toThrow();
  expect(sent).toHaveLength(0);
  const result = await recallForObservation(batch, query);
  expect(result).toMatchObject({ total: 2, encoded: 2, pending: 0, reason: "complete" });
  expect(result.groups.flat().map(r => r.text).sort()).toEqual([fact, extra].sort());
  await recallForObservation(batch, other);
  expect(sent.sort()).toEqual([statement, fact, extra].sort());
  getSqlite().prepare("DELETE FROM messages WHERE id=?").run(query);
  await expect(recallForObservation(batch, query)).rejects.toThrow();
  expect((await recallForObservation(batch, other)).total).toBe(1);
  expect(sent).toHaveLength(3);
});

it("discards a late query vector on revocation and sends no further batch", async () => {
  const id = await observe("我偏好周报附上链接");
  await observe("我偏好周报标注日期");
  const batch = authorizeConsolidation(site.owner);
  afterSend = async () => {
    const login = site.user.login;
    await saveConsolidation(login, { enabled: false, revision: consolidationView(login).revision });
  };
  await expect(recallForObservation(batch, id)).rejects.toThrow();
  expect(sent).toEqual(["我偏好周报附上链接"]);
  expect(site.service.observations(site.owner, batch.epoch)).toHaveLength(0);
});
