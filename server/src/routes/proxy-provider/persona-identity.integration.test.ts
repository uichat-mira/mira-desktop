import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { text } from "node:stream/consumers";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import { parseDurablePublicFrame } from "@ui-chat-mira/core/durable-events";
import { planInputRoom } from "@/language-models/input-room";
import { planPersonaWindow } from "@/agent/configured-context-window";
import { hasActiveDurableChat } from "@/agent/durable-runtime/chat-transport";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { requireAuth } from "@/db/auth.db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables } from "@/integrations/pi-channel/bindings";
import { resolveMainModel } from "@/language-models/main-model";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import roleRoute from "@/routes/role";
import { estimateMessageTokens, estimateMessagesTokens, estimateTextTokens } from "@/services/context-budget";
import { roleService } from "@/services/role.service";
import { threadService } from "@/services/thread.service";
import { account, openMemoryService } from "@/test-support/memory-routes";
import { sendRouteError } from "@/utils/route-errors";
import proxyProviderRoute from "./index";

// Point the memory singleton at the same disposable root as the Durable store.
let memory: ReturnType<typeof openMemoryService>;
vi.mock("@/memory/runtime.js", () => ({ get memoryService() { return memory; } }));
registerDurableFixture(root => {
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
  memory = openMemoryService(root);
});
afterEach(() => {
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

type Message = { role: string; content: string };
type Request = { model: string; messages: Message[]; tools?: unknown[] } & Record<string, unknown>;

function parameters(request: Request) {
  const keys = ["model", "temperature", "top_p", "frequency_penalty", "presence_penalty",
    "max_tokens", "max_completion_tokens", "reasoning_effort"];
  return Object.fromEntries(keys.map(key => [key, request[key]]));
}

function section(request: Request, label: string) {
  const system = request.messages.filter(m => m.role === "system").map(m => m.content).join("\n");
  const matches = system.match(/<persona>[\s\S]*?<\/persona>/g) ?? [];
  expect(matches.length, label).toBe(1);
  return matches[0]!;
}

it.each([
  ["裴夕", "曲瑾"],
  ["曲瑾", "裴夕"],
  ["裴夕", "裴夕"],
])("keeps host and preview identity across %s → %s → first revision", async (first, second) => {
  initializeChannelTables();
  initializeHarnessRuntime();
  const { login: { owner }, headers } = account();
  const app = Fastify();
  app.setErrorHandler(sendRouteError);
  const requests: Request[] = [];
  // Scripted replies deliberately include old self-reference. This tests delivery, not model quality.
  let reply: string;
  const provider = http.createServer(async (req, res) => {
    const body: Request = JSON.parse(await text(req));
    requests.push(body);
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const choice of [
      { delta: { role: "assistant", content: reply }, finish_reason: null },
      { delta: {}, finish_reason: "stop" },
    ]) res.write("data: " + JSON.stringify({
      id: "fixture", object: "chat.completion.chunk", created: 1, model: body.model,
      choices: [{ index: 0, ...choice }],
    }) + "\n\n");
    res.end("data: [DONE]\n\n");
  });
  try {
    await app.register(roleRoute);
    await app.register(async local => {
      local.addHook("preHandler", requireAuth);
      await local.register(proxyProviderRoute);
    });
    provider.listen(0, "127.0.0.1");
    await once(provider, "listening");
    const { port } = provider.address() as { port: number };
    // Leave Pi room for host-only tools and its output safety margin.
    const model = { id: "gpt-4o", name: "Wide window", contextWindow: 128000, maxTokens: 1024 };
    const connection = languageModelProviders.create(owner, {
      name: "Isolated fixture", endpoint: "http://127.0.0.1:" + port + "/v1",
      protocol: "openai-completions", apiKey: "fixture-only", models: [model],
    });
    agentLanguageModelBindings.set(owner, "main", { binding: { providerId: connection.id, modelId: model.id } });
    const setBudget = async (maxTokens: number | null) => {
      const result = await app.inject({ method: "PUT", url: "/roles/persona-budget", headers, payload: { maxTokens } });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().data).toEqual({ maxTokens });
    };
    const worldview = "潮汐剧场每晚开放。".repeat(160);
    const create = (name: string, persona: string) => roleService.createRole({
      userId: owner, name, status: "active",
      prompt: { persona, worldview, exampleDialogues: "{{user}}: FAKE-TOWN\n{{char}}: FAKE-REPLY" },
    });
    const a = create(first, "DRAFT-ONE"), b = create(second, "DRAFT-TWO");
    const { id } = threadService.createThread({ userId: owner, title: "Identity" });
    const dialogue: Message[] = [];
    const turns = [
      { role: a, limit: undefined, question: "排练定在周三。", answer: "我是" + a.name + "，记下了周三。" },
      { role: b, limit: 900, question: "我是" + b.name + "。改到周六。", answer: "我叫" + b.name + "，以周六为准。" },
      { role: a, limit: null, question: "转述一下刚才确认的改动。", answer: "已改为周六。" },
    ];

    for (const [i, { role, question, answer, limit }] of turns.entries()) {
      const { name, prompt, revisionId, avatarId } = role;
      const expected = { name, roleId: role.id, revisionId, avatarId };
      const label = "turn " + (i + 1) + " " + name + " " + prompt.persona;
      const selection = await app.inject({
        method: "PATCH", url: "/threads/" + id + "/persona", headers,
        payload: { roleId: role.id, revisionId, expectedGeneration: i },
      });
      expect(selection.json().data, label).toMatchObject(expected);
      const history = threadService.getMessages(id, owner);
      const messageId = randomUUID();
      reply = answer;
      const submit = () => app.inject({
        method: "POST", url: "/proxy/chat/default", headers,
        payload: { id, messageId, clientRequestId: randomUUID(), messages: [
          ...history.map(m => ({ id: m.id, role: m.role, parts: [{ type: "text", text: m.content }] })),
          { id: messageId, role: "user", parts: [{ type: "text", text: question }] },
        ] },
      });
      if (typeof limit === "number") {
        await setBudget(1);
        const blocked = await submit();
        expect(blocked.statusCode, blocked.body).toBe(400);
        expect(blocked.json().code).toBe("PERSONA_BUDGET_EXCEEDED");
        expect(threadService.getMessages(id, owner)).toEqual(history);
        expect(requests).toHaveLength(0);
      }
      if (limit !== undefined) await setBudget(limit);
      const desktop = await submit();
      expect(desktop.statusCode, label).toBe(200);
      await vi.waitFor(() => expect(hasActiveDurableChat(id, owner)).toBe(false));
      const events = desktop.body.split("\n").filter(l => l.startsWith("data: {")).map(l => JSON.parse(l.slice(6)));
      const binding = events.find(e => e.type === "data-durable-binding")?.data;
      expect(binding?.persona, label).toEqual(expected);
      const terminal = events.find(e => e.type === "data-durable-public" && e.data.kind === "terminal")?.data;
      expect(parseDurablePublicFrame(terminal), label).toMatchObject({
        item: { status: "answered", contextReceipt: { window: 128000, wire: 1024, history: expect.any(Number) } },
      });
      const receipt = terminal.item.contextReceipt;
      expect(parseDurablePublicFrame({ ...terminal, item: { ...terminal.item,
        contextReceipt: { ...receipt, prompt: "must never pass" } } })).toBeNull();
      expect(parseDurablePublicFrame({ ...terminal, item: { ...terminal.item,
        contextReceipt: { ...receipt, current: -1 } } })).toBeNull();
      expect(events.filter(e => e.type === "text-delta").map(e => e.delta).join(""), label).toBe(answer);
      const run = agentRunRepository.get(binding.runId)!;
      expect(run.status, label).toBe("completed");
      const admitted = run.runtimeInput!;
      expect(admitted.roleBinding, label).toMatchObject(expected);
      const saved = threadService.getMessages(id, owner);
      expect(saved.length, label).toBe(history.length + 2);
      expect(saved.at(-1)?.parts).toContainEqual(expect.objectContaining({
        name: "durable-activity", value: expect.objectContaining({ kind: "run_outcome", contextReceipt: receipt }),
      }));
      expect(saved.slice(0, -2), label).toEqual(history);
      expect(saved.at(-2), label).toMatchObject({ id: messageId, role: "user", content: question });
      expect(saved.at(-1), label).toMatchObject({
        role: "assistant", content: answer, metadata: { agent: { runId: run.id, persona: expected } },
      });

      reply = "PREVIEW-" + i;
      const preview = await app.inject({
        method: "POST", url: "/roles/preview/chat", headers, payload: { name, prompt, revisionId, question },
      });
      expect(preview.statusCode, label).toBe(200);
      const { data } = preview.json();
      expect(data.text, label).toBe(reply);
      expect(data.contextReceipt.persona, label).toBe(receipt.persona);
      expect(data.contextReceipt.omitted, label).toBe(receipt.omitted);
      expect(requests.length, label).toBe(2);
      const [main, trial] = requests.splice(0);
      const persona = section(main, label + " desktop");
      expect(section(trial, label + " preview") === persona, label + " persona parity").toBe(true);
      expect(persona === "<persona>\n" + admitted.persona!.text + "\n</persona>", label + " projection").toBe(true);
      const { sourceModel } = resolveMainModel(owner, admitted.params);
      const current = { role: "user" as const, content: question };
      const available = planInputRoom(model).inputTokens - estimateMessageTokens(current);
      // Only the host has prior dialogue. Both have ample room for the same fields.
      expect(data.coverage.budgetTokens, label).toBe(limit ?? available);
      expect(planPersonaWindow(admitted, sourceModel, { limit }).available, label)
        .toBe(limit ?? available - estimateMessagesTokens(admitted.messages.slice(0, -1)));
      if (typeof limit === "number") {
        expect(data.coverage.estimatedTokens, label).toBeLessThanOrEqual(limit);
        expect(data.coverage.fields.worldview, label).toEqual({ status: "omitted", reason: "budget" });
        expect(persona, label).not.toContain("潮汐剧场");
      } else {
        expect(data.coverage.estimatedTokens, label).toBeGreaterThan(1200);
        expect(data.coverage.fields.worldview, label).toEqual({ status: "full" });
        expect(persona, label).toContain(worldview);
      }
      expect(persona, label).not.toMatch(/budgetTokens|estimatedTokens|maxTokens|fixture-only/);
      expect(data.coverage.estimatedTokens, label).toBe(estimateTextTokens(persona));
      expect(data.coverage.fields.exampleDialogues.status, label).toBe("full");
      expect(main.model, label).toBe("gpt-4o");
      expect(main.max_completion_tokens, label).toBe(model.maxTokens);
      expect(data.effort, label).toBe(admitted.nativeEffort?.main);
      expect(parameters(trial), label).toEqual(parameters(main));
      expect(trial.tools ?? [], label).toEqual([]);
      for (const value of [JSON.stringify(name), prompt.persona, "FAKE-TOWN", "FAKE-REPLY"]) {
        expect(persona.includes(value), label + " missing " + value).toBe(true);
      }
      const excluded = [role.id, revisionId, admitted.roleBinding!.grant, role === a ? b.prompt.persona : a.prompt.persona];
      for (const request of [main, trial]) {
        const wire = JSON.stringify(request);
        expect(wire.split("<persona>").length, label).toBe(2);
        expect(wire.split(prompt.persona).length, label).toBe(2);
        for (const token of excluded) {
          expect(wire.includes(token), label + " unexpected private field").toBe(false);
        }
      }
      const visible = (r: Request) => r.messages.filter(m => m.role !== "system");
      expect(visible(trial), label + " isolated trial").toEqual([current]);
      expect(visible(main), label + " conversation").toEqual([...dialogue, current]);
      for (const prior of dialogue) {
        expect(JSON.stringify(trial).includes(prior.content), label + " history in preview").toBe(false);
      }
      dialogue.push(current, { role: "assistant", content: answer });
      if (i === 0) {
        const newer = roleService.updateRole(a.id, owner, { expectedGeneration: a.generation, name: "新版" });
        expect(newer!.revisionId).not.toBe(a.revisionId);
      }
    }
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    await app.close();
  }
});
