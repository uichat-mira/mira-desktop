import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "pi-ai-durable/providers/faux";
import { createRegistry } from "@earendil-works/pi-durable";
import type { Model } from "pi-ai-durable";
import { createDurableHostContext, type DurableHostRequest } from "./host-context";
import { openPreparedDurableMain, runPreparedDurableMain } from "./candidate";
import { createDurableGovernance } from "./governance";
import { createAgentGoal } from "../run-goal";
import { agentRunStore, configureAgentRunPersistence } from "../run-store";
import { finishAgentRunControl, startAgentRunControlLease } from "../run-control";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db";
import { threadService } from "@/services/thread.service";
import { clearHarnessInvocations } from "@/harness/invocations";
import { clearHarnessRegistry, registerTool } from "@/harness/registry";
import { terminalTool } from "@/tools/native/terminal-session.tool";
import { readTool } from "@/tools/native/read.tool";
import { createTestArtifactPath, createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { createTerminalDevRuntimeFacts, renderTerminalDevRuntimeFacts } from "@/tools/terminal/dev-runtime-facts";
import * as probeModule from "@/tools/terminal/dev-runtime-probe";
import type { AgentToolExposureState } from "../types";

const HOST_TOOLS = [readTool, terminalTool];
let root: string;
const priorDb = process.env.DATABASE_URL;
const marker = "AGT191-FIXTURE";

beforeEach(() => {
  root = createTimestampedTestArtifactPath("agt191", "disclosure");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "note.txt"), marker);
  process.env.DATABASE_URL = "file:" + path.join(root, "application.sqlite");
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  agentRunStore.clear();
  configureAgentRunPersistence({
    create: run => { agentRunRepository.createPersistedRun(run); },
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
  });
  clearHarnessRegistry();
  clearHarnessInvocations();
  HOST_TOOLS.forEach(tool => registerTool(tool));
});

afterEach(() => {
  configureAgentRunPersistence(undefined);
  agentRunStore.clear();
  resetDatabaseClients();
  clearHarnessInvocations();
  clearHarnessRegistry();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (priorDb === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = priorDb;
  fs.rmSync(root, { recursive: true, force: true });
});

const exposure = (ids: string[], offered = ids): AgentToolExposureState => ({
  exposedTools: offered,
  eligibleTools: ids,
  toolMeta: HOST_TOOLS.filter(tool => ids.includes(tool.definition.id)).map(({ definition: d }) => ({
    toolId: d.id, title: d.title, description: d.description, domain: d.domain,
    source: d.source, capabilities: d.capabilities,
    ...(offered.includes(d.id) ? { inputSchema: d.inputSchema } : {}),
  })),
});

const hostState = (options: {
  channelAccess?: { id: string; audience: "owner" | "shared" };
  workspaceRoot?: string | null;
} = {}) => createDurableHostContext({
  runId: "agt191-run", runControlLeaseId: "agt191-lease", userId: 1,
  threadId: "agt191-thread", goal: createAgentGoal("Inspect the workspace."),
  messages: [{ role: "user", content: "Inspect the workspace." }],
  workspaceRoot: options.workspaceRoot === undefined ? root : options.workspaceRoot,
  ...(options.channelAccess ? { channelAccess: options.channelAccess } : {}),
});

const agentSnapshot = (tools: string[], deferred: string[] = []) =>
  ({ agent: { tools: tools.map(name => ({ name })), deferred: deferred.map(name => ({ name })) } }) as never;

const environmentSection = (state: ReturnType<typeof hostState>, devRuntime?: ReturnType<typeof createTerminalDevRuntimeFacts>) => {
  state.toolExposure = exposure(["read", "terminal"]);
  const governance = createDurableGovernance(state, false, undefined, createRegistry(),
    devRuntime ? { devRuntime } : {});
  return governance.extension.sections!.find(section => section.key === "environment")!;
};

test("private scope with terminal discloses verified runtime facts once per environment", async () => {
  const probe = vi.spyOn(probeModule, "probeTerminalRuntime");
  const facts = createTerminalDevRuntimeFacts();
  const environment = environmentSection(hostState(), facts);
  const first = await environment.render(agentSnapshot(["read", "terminal"]), {} as never);
  for (let request = 0; request < 4; request += 1)
    expect(await environment.render(agentSnapshot(["read", "terminal"]), {} as never)).toBe(first);
  expect(first).toContain("Terminal development tools on the app Terminal PATH:");
  expect(first).toContain("- verified");
  const block = first.split("\n")
    .filter(line => line.startsWith("- ") || line.startsWith("Terminal development tools"))
    .join("\n");
  expect(block).not.toContain(root);
  expect(block).not.toContain(process.execPath);
  expect(block).not.toMatch(/\/[A-Za-z]/);
  expect(block.length).toBeLessThan(700);
  expect(facts.probeCount()).toBe(1);
  expect(probe).toHaveBeenCalledTimes(1);
}, 20_000);

test("a changed authorization environment re-probes and refreshes the disclosure", async () => {
  const facts = createTerminalDevRuntimeFacts();
  const environment = environmentSection(hostState(), facts);
  const first = await environment.render(agentSnapshot(["terminal"]), {} as never);
  expect(facts.probeCount()).toBe(1);
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "jq.cmd" : "jq"),
    "@echo off\r\necho jq-1.7.1\r\n", { mode: 0o755 });
  vi.stubEnv("PATH", [bin, process.env.PATH ?? ""].join(path.delimiter));
  const second = await environment.render(agentSnapshot(["terminal"]), {} as never);
  expect(facts.probeCount()).toBe(2);
  expect(second).not.toBe(first);
  // A workspace change is a different authorization environment too.
  const other = environmentSection(hostState({ workspaceRoot: path.join(root, "workspace") }), facts);
  fs.mkdirSync(path.join(root, "workspace"), { recursive: true });
  await other.render(agentSnapshot(["terminal"]), {} as never);
  expect(facts.probeCount()).toBe(3);
}, 20_000);

test("deferred terminal and a workspace-local CLI are disclosed without false availability", async () => {
  const environment = environmentSection(hostState());
  const deferred = await environment.render(agentSnapshot(["read"], ["terminal"]), {} as never);
  expect(deferred).toContain("Terminal development tools");

  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, process.platform === "win32" ? "jq.cmd" : "jq"), "#!/bin/sh\necho jq-1.7.1\n", { mode: 0o755 });
  vi.stubEnv("PATH", [bin, process.env.PATH ?? ""].join(path.delimiter));
  vi.stubEnv("UI_CHAT_WORKSPACE_ROOT", root);
  const facts = createTerminalDevRuntimeFacts();
  const localEnvironment = environmentSection(hostState(), facts);
  const text = await localEnvironment.render(agentSnapshot(["terminal"]), {} as never);
  expect(text).toContain("- workspace-local, not verified: jq");
  expect(text).not.toMatch(/- verified [^\n]*jq/);
}, 20_000);

test("shared audience and scope without terminal learn nothing about host CLIs", async () => {
  const probe = vi.spyOn(probeModule, "probeTerminalRuntime");
  const sharedFacts = createTerminalDevRuntimeFacts();
  const shared = environmentSection(hostState({ channelAccess: { id: "binding", audience: "shared" } }), sharedFacts);
  const sharedText = await shared.render(agentSnapshot(["terminal"]), {} as never);
  expect(sharedText).not.toContain("Terminal development tools");
  expect(sharedText).toContain("Workspace root: /workspace.");
  expect(sharedFacts.probeCount()).toBe(0);

  const privateFacts = createTerminalDevRuntimeFacts();
  const withoutTerminal = environmentSection(hostState(), privateFacts);
  const text = await withoutTerminal.render(agentSnapshot(["read"]), {} as never);
  expect(text).not.toContain("Terminal development tools");
  expect(privateFacts.probeCount()).toBe(0);
  expect(probe).not.toHaveBeenCalled();
}, 20_000);

test("scope change retracts the disclosure on the next request", async () => {
  const facts = createTerminalDevRuntimeFacts();
  const environment = environmentSection(hostState(), facts);
  expect(await environment.render(agentSnapshot(["terminal"]), {} as never)).toContain("Terminal development tools");
  expect(await environment.render(agentSnapshot(["read"]), {} as never)).not.toContain("Terminal development tools");
  expect(facts.probeCount()).toBe(1);
}, 20_000);

const call = (id: string, name: string, args: Record<string, unknown>) => fauxToolCall(name, args, { id });
const turn = (...calls: ReturnType<typeof call>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const toolResults = (result: Awaited<ReturnType<typeof runPreparedDurableMain>>) =>
  result.entries.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
const requestSections = (ctx: { messages: { role: string; sections?: Record<string, string>; toolsAdded?: { name: string }[] }[] }) => {
  const system = ctx.messages.filter(m => m.role === "system");
  return {
    sections: Object.assign({}, ...system.map(m => m.sections ?? {})),
    tools: system.flatMap(m => m.toolsAdded ?? []).map(tool => tool.name),
  };
};

async function run(
  view: AgentToolExposureState,
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
  childResponses?: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
) {
  const faux = fauxProvider({ models: [{ id: "faux-1", input: ["text"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const child = fauxProvider({ provider: "fixture-agentTask" });
  if (childResponses) {
    models.setProvider(child.provider);
    child.setResponses(childResponses);
  }
  const model = { provider: "faux", modelId: "faux-1" };
  const sourceModel = { ...faux.getModel(), api: "openai-completions", input: ["text"] } as Model<"openai-completions">;
  const messages = [{ role: "user" as const, content: "Inspect the workspace." }];
  const thread = threadService.createThread({ userId: 1, title: "AGT-191 disclosure" });
  const goal = createAgentGoal(messages[0].content);
  const owner = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, workspaceRoot: root } });
  agentRunStore.update(owner.id, { status: "running" });
  const lease = startAgentRunControlLease(owner.id);
  const input: DurableHostRequest = { runId: owner.id, runControlLeaseId: lease.leaseId, userId: 1, threadId: thread.id, goal, messages, workspaceRoot: root };
  try {
    return await runPreparedDurableMain(input,
      { storageRoot: path.join(root, "durable"), maxTurns: 8, child: Boolean(childResponses) },
      { models, model, sourceModel, ...(childResponses ? { childModel: { provider: "fixture-agentTask", modelId: child.getModel().id } } : {}) },
      async () => ({ toolExposure: view }));
  } finally {
    finishAgentRunControl(owner.id, lease.leaseId);
  }
}

const openApprovedRun = async (
  view: AgentToolExposureState,
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
) => {
  const faux = fauxProvider({ models: [{ id: "faux-1", input: ["text"] }] });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(responses);
  const model = { provider: "faux", modelId: "faux-1" };
  const sourceModel = { ...faux.getModel(), api: "openai-completions", input: ["text"] } as Model<"openai-completions">;
  const messages = [{ role: "user" as const, content: "Inspect the workspace." }];
  const thread = threadService.createThread({ userId: 1, title: "AGT-191 approval" });
  const goal = createAgentGoal(messages[0].content);
  const owner = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, workspaceRoot: root } });
  agentRunStore.update(owner.id, { status: "running" });
  const lease = startAgentRunControlLease(owner.id);
  const input: DurableHostRequest = { runId: owner.id, runControlLeaseId: lease.leaseId, userId: 1, threadId: thread.id, goal, messages, workspaceRoot: root };
  const opened = await openPreparedDurableMain(input,
    { storageRoot: path.join(root, "durable"), maxTurns: 8, approval: "start" },
    { models, model, sourceModel },
    async () => ({ toolExposure: view }));
  return {
    opened,
    finish: () => { finishAgentRunControl(owner.id, lease.leaseId); },
  };
};

const pendingApproval = async (opened: Awaited<ReturnType<typeof openPreparedDurableMain>>, toolId: string) => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const pending = (await opened.pending()).find(entry => entry.identity.toolId === toolId);
    if (pending) return pending;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Approval wait not observed for " + toolId);
};

test("actual Pi Durable request carries the facts and an approved terminal call runs the same runtime", async () => {
  const probe = vi.spyOn(probeModule, "probeTerminalRuntime");
  const captured: { sections: Record<string, string>; tools: string[] }[] = [];
  const run = await openApprovedRun(exposure(["read", "terminal"]), [
    ctx => {
      captured.push(requestSections(ctx as never));
      return turn(call("version", "terminal", { command: "node --version" }));
    },
    ctx => {
      captured.push(requestSections(ctx as never));
      return fauxAssistantMessage("Node is available.");
    },
  ]);
  try {
    const approval = await pendingApproval(run.opened, "terminal");
    await run.opened.decide(1, approval.identity, true);
    const result = await run.opened.wait();
    expect(result.status).toBe("answered");
    const environment = captured[0].sections.environment;
    expect(environment).toContain("Terminal development tools on the app Terminal PATH:");
    expect(captured[0].tools).toContain("terminal");
    // Two native rounds reuse the run's facts: the section text is identical.
    expect(captured[1].sections.environment).toBe(environment);
    expect(probe).toHaveBeenCalledTimes(1);

    const records = toolResults(result);
    expect(records).toHaveLength(1);
    expect(records[0].isError, JSON.stringify(records[0])).toBe(false);
    // The approved Terminal really executed the disclosed command.
    const terminal = JSON.parse((records[0].content[0] as { text: string }).text);
    expect(terminal).toMatchObject({ command: "node --version", exitCode: 0, timedOut: false });
    expect(terminal.stdout).toMatch(/^v\d+\.\d+/);

    // The request disclosure is exactly the same-environment fact source output.
    const runProbeCalls = probe.mock.calls.length;
    const shell = (await import("@/harness/environment")).getHarnessEnvironmentSnapshot().terminal.shellProfile.shell;
    const sameEnvironment = renderTerminalDevRuntimeFacts(
      await probeModule.probeTerminalRuntime(shell, root, process.env),
    );
    expect(environment).toContain(sameEnvironment);

    fs.writeFileSync(createTestArtifactPath("agt191", "model-request.json"), JSON.stringify({
      model: "faux-1", approval: approval.identity, capture: captured,
      sameEnvironmentProbe: sameEnvironment, terminalResult: terminal,
      runProbeCalls, probeCallsIncludingVerificationProbe: probe.mock.calls.length,
    }, null, 2));
  } finally {
    await run.opened.close();
    run.finish();
  }
}, 40_000);

test("a delegated Child in the same environment reuses Main's facts instead of re-probing", async () => {
  const probe = vi.spyOn(probeModule, "probeTerminalRuntime");
  const mainSections: string[] = [];
  const childSections: string[] = [];
  const result = await run(exposure(["read", "terminal"]), [
    ctx => {
      mainSections.push(requestSections(ctx as never).sections.environment);
      return turn(call("parent", "delegate_task", {
        goal: "Report note.txt content and the available development tools.",
        acceptanceCriteria: ["Content reported"],
      }));
    },
    fauxAssistantMessage("Child reported the version."),
  ], [
    ctx => {
      childSections.push(requestSections(ctx as never).sections.environment);
      return turn(call("child-read", "read", { path: "note.txt" }));
    },
    fauxAssistantMessage("Child finished."),
  ]);
  expect(childSections).toHaveLength(1);
  expect(childSections[0]).toContain("Terminal development tools");
  expect(childSections[0]).toBe(mainSections[0]);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(toolResults(result).map(record => record.details)).toEqual([
    expect.objectContaining({ status: "returned" }),
  ]);

  fs.writeFileSync(createTestArtifactPath("agt191", "child-request.json"), JSON.stringify({
    mainEnvironment: mainSections[0], childEnvironment: childSections[0],
    probeCount: probe.mock.calls.length, toolResults: toolResults(result).map(r => r.details),
  }, null, 2));
}, 40_000);

test("a scope without terminal never discloses host CLIs to a Child either", async () => {
  const probe = vi.spyOn(probeModule, "probeTerminalRuntime");
  const childSections: string[] = [];
  const result = await run(exposure(["read"]), [
    ctx => {
      expect(requestSections(ctx as never).sections.environment).not.toContain("Terminal development tools");
      return turn(call("parent", "delegate_task", { goal: "Read note.txt.", acceptanceCriteria: ["Content reported"] }));
    },
    fauxAssistantMessage("Child read it."),
  ], [
    ctx => {
      childSections.push(requestSections(ctx as never).sections.environment);
      return turn(call("child-read", "read", { path: "note.txt" }));
    },
    fauxAssistantMessage("Child finished."),
  ]);
  expect(childSections).toHaveLength(1);
  expect(childSections[0]).not.toContain("Terminal development tools");
  expect(probe).not.toHaveBeenCalled();
  expect(result.status).toBe("answered");
}, 30_000);
