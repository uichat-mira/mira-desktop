import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContextWindowRequiredError, resolveContextPreferences, type ContextPreferenceLayers } from "@ui-chat-mira/core/context-preferences";
import { getSqlite, resetDatabaseClients } from "@/db";
import { requireAuth } from "@/db/auth.db";
import { readContextPreferences } from "@/db/repositories/context-preferences";
import { savePersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { setThreadModel } from "@/language-models/thread-model";
import { roleService } from "@/services/role.service";
import { account, closeMemoryRoutes, openMemoryRoutes } from "@/test-support/memory-routes";
import executionSettings from "./agent-execution-settings";

it("inherits soft priorities and intersects hard bounds after subtracting mandatory content", () => {
  const layers: ContextPreferenceLayers = {
    account: {
      history: { priority: "high", percent: 20 }, memory: { priority: "low", maxTokens: 50 },
      preferAnswer: true, replyMaxTokens: 500,
    },
    thread: {
      history: { priority: "normal", maxTokens: 80 }, memory: { percent: 40 },
      tools: { percent: 1 }, preferAnswer: false, replyMaxTokens: 800,
    },
  };
  expect(resolveContextPreferences(layers, 377, true)).toEqual({
    history: { weight: 1, limit: 75 }, memory: { weight: 0.5, limit: 50 }, background: { weight: 1 },
    persona: { weight: 1 }, tools: { weight: 1, limit: 3 }, preferAnswer: false, replyMaxTokens: 500,
  });
  expect(resolveContextPreferences(layers, 10000, true).history.limit).toBe(80);
  expect(resolveContextPreferences(layers, 1, true).tools.limit).toBe(0);
  const huge: ContextPreferenceLayers = { account: { tools: { percent: 33 } }, thread: {} };
  expect(resolveContextPreferences(huge, Number.MAX_SAFE_INTEGER, true).tools.limit).toBe(2_972_375_754_064_527);
  expect(() => resolveContextPreferences(layers, 377, false)).toThrow(ContextWindowRequiredError);
  expect(resolveContextPreferences({ ...layers, thread: {} }, 377, true).history.weight).toBe(2);
});

describe("isolated context preference settings", () => {
  let fixture: Awaited<ReturnType<typeof openMemoryRoutes>>;
  let providerId: string;
  const path = "/agent-context-settings";
  const thread = path + "/thread";
  const request = (url: string, payload?: object, headers: Record<string, string> = fixture.user.headers) =>
    fixture.app.inject({ method: payload ? "PUT" : "GET", url, headers, payload });
  const save = (url: string, settings: object, expected: object = {}) => request(url, { expected, settings });

  beforeEach(async () => {
    fixture = await openMemoryRoutes("context-preferences");
    const { app, owner } = fixture;
    app.addHook("preHandler", requireAuth);
    app.addHook("preHandler", async request => {
      if (request.headers["x-cloud"]) Object.assign(request, { cloudRemoteCaller: { id: "cloud" } });
      if (request.headers["x-device"]) Object.assign(request, { remoteDevice: { id: "paired" } });
    });
    await app.register(executionSettings);
    const provider = languageModelProviders.create(owner, {
      name: "Local", protocol: "openai-completions", endpoint: "https://isolated.invalid/v1",
      models: [{ id: "wide", name: "Wide", contextWindow: 65536, maxTokens: 8192 }, { id: "unlisted", name: "Other" }],
    });
    providerId = provider.id;
    agentLanguageModelBindings.set(owner, "main", { binding: { providerId, modelId: "wide" } });
  });
  afterEach(async () => closeMemoryRoutes(fixture.app, fixture.root));

  it("persists per owner and per thread, rejects stale writes, clears each layer and leaves running snapshots intact", async () => {
    const top = { memory: { percent: 30 }, replyMaxTokens: 1024 };
    const local = { history: { priority: "high" }, replyMaxTokens: 6000 };
    expect((await save(path, top)).statusCode).toBe(200);
    const result = await save(thread, local);
    expect(result.json().data).toMatchObject({ account: top, thread: local });
    expect(result.body).not.toContain("isolated.invalid");
    const admitted = readContextPreferences(fixture.owner, "thread");
    expect((await save(thread, {})).statusCode).toBe(409);
    resetDatabaseClients();
    expect(readContextPreferences(fixture.owner, "thread")).toEqual(admitted);
    expect(readContextPreferences(fixture.owner)).toEqual({ account: top, thread: {} });
    expect((await save(thread, {}, local)).json().data).toMatchObject({ thread: {}, account: top });
    expect((await save(path, {}, top)).statusCode).toBe(200);
    expect(getSqlite().prepare("SELECT * FROM context_preferences").all()).toHaveLength(0);
    expect(admitted).toEqual({ account: top, thread: local });
  });

  it("uses the current model, reports independent persona and role ceilings, and rejects undefined ratios", async () => {
    const { owner } = fixture;
    const role = roleService.createRole({ userId: owner, name: "A", llmProfile: { maxTokens: 128 } });
    getSqlite().prepare("UPDATE threads SET role_id=? WHERE id='thread'").run(role.id);
    savePersonaBudgetLimit(owner, 555);
    const ratio = { history: { percent: 40 } };
    expect((await save(thread, ratio)).json().data).toMatchObject({
      personaMaxTokens: 555, roleMaxTokens: 128,
      model: { scope: "account", contextWindow: 65536, maxTokens: 8192, sources: { contextWindow: "manual" } },
    });
    setThreadModel("thread", { providerId, modelId: "unlisted" });
    expect((await request(thread)).json().data).toMatchObject({
      model: { scope: "thread", name: "Other", sources: { contextWindow: "unknown" } }, thread: ratio,
    });
    expect((await save(thread, { history: { percent: 50 } }, ratio)).statusCode).toBe(400);
    expect((await save(thread, {}, ratio)).statusCode).toBe(200);
    expect((await save(thread, { history: { maxTokens: 500 } })).statusCode).toBe(200);
    setThreadModel("thread", null);
    expect((await request(thread)).json().data.model.contextWindow).toBe(65536);
  });

  it("rejects remote readers, other accounts, deleted and temporary threads", async () => {
    const other = account();
    expect((await save(path, { replyMaxTokens: 128 })).statusCode).toBe(200);
    expect((await request(path, undefined, other.headers)).json().data.account).toEqual({});
    expect((await request(thread, undefined, other.headers)).statusCode).toBe(404);
    expect((await request(thread, { expected: {}, settings: {} }, other.headers)).statusCode).toBe(404);
    for (const header of ["x-device", "x-cloud"]) {
      const headers = { ...fixture.user.headers, [header]: "1" };
      expect((await request(path, undefined, headers)).statusCode).toBe(403);
      expect((await request(thread, { expected: {}, settings: {} }, headers)).statusCode).toBe(403);
    }
    expect((await request(path, undefined, {})).statusCode).toBe(401);
    expect((await request(path + "/absent")).statusCode).toBe(404);
    expect((await save(thread, { background: { maxTokens: 640 } })).statusCode).toBe(200);
    getSqlite().exec("UPDATE threads SET temporary=1 WHERE id='thread'");
    expect((await request(thread)).statusCode).toBe(404);
    getSqlite().exec("DELETE FROM threads WHERE id='thread'");
    expect(readContextPreferences(fixture.owner, "thread").thread).toEqual({});
  });

  it("rejects malformed values atomically without treating them as a clear", async () => {
    const saved = { preferAnswer: true };
    expect((await save(path, saved)).statusCode).toBe(200);
    for (const invalid of [
      { tools: { priority: "high" } }, { tools: {} }, { tools: { percent: 1, maxTokens: 30 } },
      { maxTokens: 2 }, { preferAnswer: "false" }, { history: { percent: 101 } },
      { tools: { percent: 0 } }, { memory: { percent: 5, maxTokens: 100 } },
      { persona: { priority: "random" } }, { background: { maxTokens: 1.5 } },
      { replyMaxTokens: Number.MAX_SAFE_INTEGER + 1 }, { replyMaxTokens: "4096" },
    ]) expect((await save(path, invalid, saved)).statusCode).toBe(400);
    expect(readContextPreferences(fixture.owner).account).toEqual(saved);
  });
});
