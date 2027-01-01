import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { registerDurableFixture } from "@/agent/durable-runtime/durable-test-fixture";
import { safeCall } from "@/agent/durable-runtime/public-events";
import { getSqlite } from "@/db";
import { createLocalLoginAccessToken, verifyScheduleLogin } from "@/db/auth.db";
import { userRepository } from "@/db/repositories";
import { initializeScheduleDatabase } from "@/db/schedule.db";
import { initializeHarnessRuntime, resetHarnessRuntime } from "@/harness/runtime";
import { initializeChannelTables } from "@/integrations/pi-channel/bindings";
import { submitHostChat } from "@/routes/proxy-provider/host-chat";
import { threadService } from "@/services/thread.service";
import { fixtureMainModel } from "@/test-support/language-model-fixture";
import { bindScheduleSession } from "./session";
import { handleProposal } from "./proposal";

const tool = "schedule_proposal";
const proposal = {
  title: "稳定性周报", purpose: "report", instructions: "Prepare a stability report draft.",
  rule: { kind: "calendar", zone: "Asia/Shanghai", start: "2038-01-01T18:00:00+08:00", frequency: "WEEKLY", weekdays: ["FR"] },
};
let token: string, userId: number, endpoint: string, unbind: () => void;
const calls: { names: string[]; body: string }[] = [];
let beforeProposal: (() => void) | undefined;
const model = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const names = JSON.parse(body).tools?.map((t: { function: { name: string } }) => t.function.name) ?? [];
  calls.push({ names, body });
  const packet = (delta: object, finish_reason: string | null) => "data: " + JSON.stringify({
    id: "schedule-proposal", object: "chat.completion.chunk", created: 1, model: "gpt-4o",
    choices: [{ index: 0, delta, finish_reason }],
  }) + "\n\n";
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  if (calls.length === 2) beforeProposal?.();
  const name = calls.length === 1 ? "tool_search" : tool;
  const invoke = calls.length <= 2;
  const delta = invoke ? { tool_calls: [{
    index: 0, id: "call-" + calls.length, type: "function",
    function: { name, arguments: JSON.stringify(calls.length === 1 ? { query: tool } : proposal) },
  }] } : { content: "Check the draft." };
  res.end(packet({ role: "assistant", ...delta }, null) + packet({}, invoke ? "tool_calls" : "stop") + "data: [DONE]\n\n");
});

beforeAll(async () => {
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  endpoint = "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1";
});
afterAll(async () => {
  model.closeAllConnections();
  await new Promise<void>(resolve => model.close(() => resolve()));
});
registerDurableFixture(root => {
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  vi.stubEnv("LANGUAGE_MODEL_SETTINGS_SECRET", randomUUID());
  vi.stubEnv("JWT_SECRET", randomUUID());
});
beforeEach(() => {
  calls.length = 0;
  beforeProposal = undefined;
  initializeScheduleDatabase();
  initializeChannelTables();
  initializeHarnessRuntime();
  const user = userRepository.create({ username: "local", passwordHash: "x", role: "user", isActive: true });
  userId = user.id;
  token = createLocalLoginAccessToken(user);
  unbind = bindScheduleSession(getSqlite(), verifyScheduleLogin(token)!);
  fixtureMainModel(userId, endpoint, "gpt-4o");
});
afterEach(() => {
  unbind();
  resetHarnessRuntime();
  vi.unstubAllEnvs();
});

async function send(remote = false) {
  const threadId = threadService.createThread({ userId, title: "Local thread" }).id;
  const body = {
    id: threadId, messageId: randomUUID(), appendAtTail: { expectedTailMessageId: null },
    messages: [{ role: "user" as const, parts: [{ type: "text" as const, text: "Draft a scheduled weekly report." }] }],
  };
  const { run, stream, settled } = await submitHostChat({
    userId, provider: "default", isRemoteCaller: remote, body, localBrowserToken: token,
  });
  stream.destroy();
  await settled;
  return run;
}

const plans = () => getSqlite().prepare("SELECT count(*) FROM schedule_plans").pluck().get();
const drafts = () => getSqlite().prepare("SELECT count(*) FROM schedule_proposals").pluck().get();

it("discovers the governed proposal on the Host and binds one confirmation to the exact public tool result", async () => {
  const run = await send();
  expect(calls[0].names).toContain("tool_search");
  expect(calls[0].names).not.toContain(tool);
  expect(calls[0].body).toContain("Local schedule time:");
  expect(calls[1].names).toContain(tool);
  expect(calls).toHaveLength(3);
  expect(drafts()).toBe(1);
  expect(plans()).toBe(0);
  const assistant = threadService.getMessageById(run.assistantMessageId!, userId)!;
  const result = assistant.parts.flatMap(part => part.type === "data" && part.name === "durable-activity"
    ? [part.value as { kind: string; toolId?: string; taskId: number; callId: string }] : [])
    .find(item => item.kind === "tool" && item.toolId === tool)!;
  expect(result).toMatchObject({ status: "completed", callId: safeCall("call-2") });
  const target = { threadId: run.threadId, runId: run.id, taskId: result.taskId, callId: result.callId };
  const login = verifyScheduleLogin(token)!;
  await expect(handleProposal(login, "open", { target: { ...target, taskId: result.taskId + 1 } })).rejects.toThrow();
  const open = await handleProposal(login, "open", { target });
  expect(open).toMatchObject({ state: "pending", draft: proposal });
  const preview = await handleProposal(login, "preview", { target, definition: proposal });
  if (!("reviewId" in preview)) throw Error("Missing review");
  const body = { target, definition: proposal, reviewId: preview.reviewId };
  await expect(handleProposal(login, "confirm", { ...body, definition: { ...proposal, title: "Modified" } })).rejects.toThrow();
  expect(plans()).toBe(0);
  const plan = await handleProposal(login, "confirm", body);
  expect(await handleProposal(login, "confirm", body)).toEqual(plan);
  expect(await handleProposal(login, "open", { target })).toMatchObject({ state: "created", plan });
  expect(plans()).toBe(1);
}, 15000);

it("keeps remote sends out of proposal discovery and ignores a forged tool call", async () => {
  const run = await send(true);
  expect(run.runtimeInput?.localScheduleAuthor).toBeUndefined();
  expect(calls[0].body).not.toContain("Local schedule time:");
  expect(calls.every(request => !request.names.includes(tool))).toBe(true);
  expect(drafts()).toBe(0);
  expect(plans()).toBe(0);
}, 15000);

it("revokes an already-disclosed proposal when the local login ends", async () => {
  beforeProposal = () => unbind();
  await send();
  expect(calls[1].names).toContain(tool);
  expect(drafts()).toBe(0);
  expect(plans()).toBe(0);
}, 15000);
