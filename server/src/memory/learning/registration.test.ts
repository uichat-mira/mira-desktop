import { spawnSync } from "node:child_process";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getSqlite, userRepository } from "@/db";
import { createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables, privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { agentLanguageModelBindings } from "@/language-models/repository";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { bindScheduleSession } from "@/schedules/session";
import { setRoleEnabled } from "@/db/role-lifecycle";
import { roleService } from "@/services/role.service";
import { threadService } from "@/services/thread.service";
import { durableChatStorageRoot } from "@/agent/durable-runtime/chat-transport";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { finishPreference, recoverPreferences } from "@/agent/durable-runtime/preference-task";
import { replayPeer, links as bare, first } from "../../../../scripts/memory-smoke/phase2/host";
import { createMemoryService } from "../memory-store";
import { withMemoryDatabase } from "../memory-versions";
import { authorizeConsolidation, consolidationView, saveConsolidation } from "../consolidation/authority";
import { collectObservations } from "./evidence";

const links = "我偏好周报附上原始链接";
const peer = replayPeer();
let endpoint: string, root: string, owner: number, token: string, unbind: () => void;
let login: NonNullable<ReturnType<typeof verifyScheduleLogin>>;
let service: ReturnType<typeof createMemoryService>;
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return service; } }));

beforeAll(async () => { endpoint = await peer.listen(); });
afterAll(() => peer.close());
function reopen() {
  service = createMemoryService(root, { async propose() { throw Error("Unexpected model"); } }, privateMemoryAudience);
}
registerDurableFixture(directory => {
  root = path.join(directory, "memory");
  vi.stubEnv("UI_CHAT_DATABASE_DIR", directory);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", directory);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
  reopen();
});
beforeEach(async () => {
  initializeChannelTables();
  initializeScheduleDatabase();
  initializeHarnessRuntime();
  const user = userRepository.create({ username: "local", passwordHash: "x", role: "user", isActive: true });
  owner = user.id;
  token = createLocalLoginAccessToken(user);
  login = verifyScheduleLogin(token)!;
  unbind = bindScheduleSession(getSqlite(), login);
  fixtureMainModel(owner, endpoint, "gpt-4o");
  agentLanguageModelBindings.set(owner, "utility", { binding: agentLanguageModelBindings.get(owner).main });
  await service.setAutoRemember(owner, true);
  await enable();
});
afterEach(() => {
  unbind();
  vi.restoreAllMocks();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

async function enable() {
  const view = consolidationView(login);
  await saveConsolidation(login, {
    revision: view.revision, enabled: true, model: null, frequency: view.frequency,
    consent: { newDesktopMessages: true, currentMemories: true, generationRevision: view.generation!.revision },
  });
}
const marker = (id: string) => getSqlite().prepare("SELECT preference_grant FROM agent_runs WHERE id=?").pluck().get(id);
const collect = () => collectObservations(authorizeConsolidation(owner));

async function send(text: string, desktop = true) {
  const threadId = threadService.createThread({ userId: owner, title: "Observation" }).id;
  const wire = peer.capture({});
  let ticket: unknown;
  const { run, stream, settled } = await submitHostChat({
    userId: owner, provider: "default", isRemoteCaller: false, localBrowserToken: desktop ? token : undefined,
    body: { id: threadId, clientRequestId: randomUUID(), messages: [{ role: "user", parts: [{type: "text", text}] }] },
    onAdmitted(id) { ticket = marker(id); },
  });
  stream.destroy();
  await settled;
  await setImmediate();
  await finishPreference(run.id, durableChatStorageRoot());
  expect(wire.filter(call => call.utility)).toHaveLength(0);
  expect(wire).toHaveLength(1);
  expect(marker(run.id)).toBeNull();
  return { id: run.id, parent: run.assistantParentId!, threadId, ticket };
}

it("retains a same-topic addition once, without publishing it or calling the single-turn model", async () => {
  await service.change(owner, { action: "create", operationId: randomUUID(), kind: "preference", content: first });
  const before = authorizeConsolidation(owner);
  const row = await send(links);
  expect(row.ticket).toEqual(expect.any(String));
  expect(row.ticket).not.toContain(links);
  expect(collect().sources).toMatchObject([{ userMessageId: row.parent, text: links, runId: row.id }]);
  expect(() => collectObservations(before)).toThrow();
  expect(service.processedTurns(owner, row.threadId).size).toBe(0);
  expect(service.projectionState(owner).current.map(r => r.content)).toEqual([first]);
  const stored = withMemoryDatabase(root, owner, db => db.prepare("SELECT * FROM observations").all());
  expect(JSON.stringify(stored)).not.toContain(links);
  const next = await send("我喜欢周报标注日期");
  expect(collect().support).toMatchObject({ messages: 2, conversations: 2 });
  expect((await send("以后请叫我小林")).ticket).toBeNull();
  expect((await send("我喜欢周报包括风险", false)).ticket).toBeNull();
  expect(collect().sources.map(s => s.userMessageId)).toContain(next.parent);
}, 30000);

it("does not issue an observation ticket for ambiguous, mixed or named interactions", async () => {
  expect((await send(bare)).ticket).toBeNull();
  const task = "我喜欢云帆按日期排序";
  expect((await send(task)).ticket).toEqual(expect.any(String));
  expect(collect().sources).toHaveLength(1);
  const role = roleService.createRole({ userId: owner, name: "云帆", status: "active" });
  expect(collect().sources).toHaveLength(0);
  expect(setRoleEnabled(owner, role.id, 1, false)).toBe(true);
  expect(collect().sources).toHaveLength(0);
  for (const text of [task, first, "我希望以后周报附上原始链接", "以后你管我叫小舟", "以后你管我叫小舟，简报先给结论", "以后所有人格都叫我小舟"])
    expect((await send(text)).ticket, text).toBeNull();
  expect(collect().sources).toHaveLength(0);
  expect(service.projectionState(owner).current).toHaveLength(0);
}, 30000);

it("does not count a regenerated answer or a rewritten branch as a new expression", async () => {
  const turn = await send(links);
  const submit = async (id: string) => {
    const wire = peer.capture({});
    const { run, stream, settled } = await submitHostChat({
      userId: owner, provider: "default", isRemoteCaller: false, localBrowserToken: token,
      body: { id: turn.threadId, clientRequestId: randomUUID(),
        messages: [{ id, role: "user", parts: [{ type: "text", text: links }] }] },
      onAdmitted(runId) { expect(marker(runId)).toBeNull(); },
    });
    stream.destroy();
    await settled;
    await setImmediate();
    expect(marker(run.id)).toBeNull();
    expect(wire.map(sample => sample.utility)).toEqual([false]);
  };
  await submit(turn.parent);
  expect(collect().sources.map(s => s.runId)).toEqual([turn.id]);
  await submit(randomUUID());
  expect(collect().sources).toHaveLength(0);
}, 20000);

it("reopens the marker after interruption, and never counts a committed source twice", async () => {
  const { id, ticket } = await send(links);
  const restore = () => getSqlite().prepare("UPDATE agent_runs SET preference_grant=? WHERE id=?").run(ticket, id);
  withMemoryDatabase(root, owner, db => db.exec("DELETE FROM observations"));
  restore();
  reopen();
  unbind();
  await recoverPreferences(durableChatStorageRoot());
  expect(marker(id)).toBe(ticket);
  unbind = bindScheduleSession(getSqlite(), login);
  withMemoryDatabase(root, owner, db => db.exec(`CREATE TRIGGER interrupt_registration
    BEFORE INSERT ON observations BEGIN SELECT raise(ABORT, 'fixture interruption'); END`));
  await expect(finishPreference(id, durableChatStorageRoot())).rejects.toThrow("fixture interruption");
  expect(marker(id)).toBe(ticket);
  withMemoryDatabase(root, owner, db => db.exec("DROP TRIGGER interrupt_registration"));

  // The child commits the reference and dies before clearing the Run marker.
  const server = fileURLToPath(new URL("../../../", import.meta.url));
  const child = spawnSync(process.execPath, ["--import", "tsx", "../scripts/memory-smoke/phase2/observation-crash.mts",
    id, JSON.stringify(login)], {
    cwd: server, timeout: 20000, encoding: "utf8",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      DATABASE_URL: process.env.DATABASE_URL, UI_CHAT_DATABASE_DIR: path.dirname(root),
      LANGUAGE_MODEL_SETTINGS_SECRET: process.env.LANGUAGE_MODEL_SETTINGS_SECRET,
    },
  });
  expect(child.error).toBeUndefined();
  expect(child.stdout, child.stderr).toContain("registered");
  if (process.platform !== "win32") expect(child.signal).toBe("SIGKILL");
  expect(marker(id)).toBe(ticket);
  expect(collect().sources).toHaveLength(1);
  await recoverPreferences(durableChatStorageRoot(), owner);
  expect(marker(id)).toBeNull();
  expect(collect().sources).toHaveLength(1);
  const old = authorizeConsolidation(owner);
  await saveConsolidation(login, { revision: consolidationView(login).revision, enabled: false });
  await enable();
  restore();
  await recoverPreferences(durableChatStorageRoot(), owner);
  expect(collect().sources).toHaveLength(0);
  expect(() => collectObservations(old)).toThrow();
}, 30000);

it("retains unrelated sources across corrections and never revives edited or deleted messages", async () => {
  const edit = await send(links);
  const remove = await send("我喜欢代码评审列出风险");
  const record = await service.change(owner, { action: "create", operationId: randomUUID(), kind: "fact", content: "金鱼缸放在阳台" });
  const old = authorizeConsolidation(owner);
  await service.change(owner, { action: "replace", id: record.id, expectedVersion: 1,
    operationId: randomUUID(), kind: "fact", content: "金鱼缸放在客厅" });
  expect(() => collectObservations(old)).toThrow();
  expect(collect().sources).toHaveLength(2);
  const db = getSqlite();
  const change = db.prepare("UPDATE messages SET content=? WHERE id=?");
  change.run("我喜欢周报用表格", edit.parent);
  change.run(links, edit.parent);
  expect(collect().sources.map(s => s.runId)).toEqual([remove.id]);
  db.prepare("DELETE FROM messages WHERE id=?").run(remove.parent);
  expect(collect().sources).toHaveLength(0);
}, 20000);
