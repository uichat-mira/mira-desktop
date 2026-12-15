/** Explicit real-model smoke: only disposable workspace, in-memory application
 * DB, actual registered read/list tools, and a separately owned native Session.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "../src/db/knowledge-base.db";
import { initializeRoleDatabase } from "../src/db/role.db";
import { initializeThreadDatabase } from "../src/db/thread.db";
import { resetDatabaseClients, modelConfigRepository } from "../src/db";
import { providerSettingsService } from "../src/services/provider-settings.service";
import { threadService } from "../src/services/thread.service";
import { clearHarnessRegistry, registerTool } from "../src/harness/registry";
import { readTool } from "../src/tools/native/read.tool";
import { listTool } from "../src/tools/native/list.tool";
import { agentRunStore } from "../src/agent/run-store";
import { createAgentGoal } from "../src/agent/run-goal";
import { startAgentRunControlLease, finishAgentRunControl, cancelAgentRunExecution } from "../src/agent/run-control";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { DEFAULT_NATIVE_EXECUTION } from "../src/agent/execution-settings";
import { runConfiguredDurableMain } from "../src/agent/durable-runtime/candidate";

async function main() {
  assert.equal(process.env.DATABASE_URL, "file::memory:");
  assert.equal(process.version, "v26.13.1");
  const key = process.env.RESEARCH_API_KEY, baseUrl = process.env.RESEARCH_BASE_URL, model = process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  assert.ok(key && baseUrl && model, "Research connection unavailable.");
  const url = new URL(baseUrl);
  assert.equal(url.protocol, "https:");
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase();
  initializeRoleDatabase(); initializeThreadDatabase();
  const connection = providerSettingsService.createProviderConnection({
    templateCode: "openai-compatible-custom", displayName: "AGT-078 isolated fixture", baseUrl, apiKey: key,
  });
  modelConfigRepository.upsertDefault({
    type: "llm", name: model, params: JSON.stringify({ maxTokens: 2048, contextWindow: 128000, temperature: 0.2 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  modelConfigRepository.upsertDefault({
    type: "task", name: model, params: JSON.stringify({ maxTokens: 512, contextWindow: 128000, temperature: 0 }),
    providerConnectionId: connection.id, remoteModelId: model,
  });
  const root = createTimestampedTestArtifactPath("workspace", "durable-governance");
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const marker = "MIRA-" + crypto.randomUUID().slice(0, 12);
  const filename = "note-" + crypto.randomUUID().slice(0, 8) + ".txt";
  fs.writeFileSync(path.join(workspace, filename), marker + "\n");
  clearHarnessRegistry(); registerTool(readTool); registerTool(listTool);
  const label = "LABEL-" + crypto.randomUUID().slice(0, 8);
  const messages = [
    { role: "user" as const, content: "My reference label is " + label + "." },
    { role: "assistant" as const, content: "Understood." },
    { role: "user" as const, content: "List the current workspace, read the text note you find there, and report its exact content, filename and my earlier reference label. Do not write anything." },
  ];
  const requestContextMessages = [{ role: "system" as const, content: "You are Mira. Answer naturally from actual tool results." }];
  const thread = threadService.createThread({ userId: 1, title: "AGT-078 real tool fixture" });
  const goal = createAgentGoal(messages.at(-1)!.content);
  const run = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, requestContextMessages, workspaceRoot: workspace, nativeExecution: DEFAULT_NATIVE_EXECUTION } });
  agentRunStore.update(run.id, { status: "running" });
  const lease = startAgentRunControlLease(run.id);
  const timer = setTimeout(() => cancelAgentRunExecution(run.id), 75_000);
  const started = performance.now();
  try {
    const result = await runConfiguredDurableMain({
      runId: run.id, runControlLeaseId: lease.leaseId, threadId: thread.id,
      userId: 1, goal, messages, requestContextMessages, workspaceRoot: workspace,
    }, { storageRoot: path.join(root, "durable"), maxTurns: DEFAULT_NATIVE_EXECUTION.maxTurns, autoCompaction: DEFAULT_NATIVE_EXECUTION.autoCompaction });
    const results = result.entries.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");
    const executed = results.flatMap(r => {
      const d = r.details as {status?:string;frozenCallId?:string;inputHash?:string;invocationId?:string}|undefined;
      return d?.status === "completed" ? [{toolName:r.toolName,content:r.content,frozenCallId:d.frozenCallId,inputHash:d.inputHash,invocationId:d.invocationId}] : [];
    });
    const correlated = executed.length > 0 && executed.every(e => typeof e.frozenCallId === "string" &&
      typeof e.inputHash === "string" && typeof e.invocationId === "string");
    const list = executed.some(e => e.toolName === "list" && JSON.stringify(e.content).includes(filename));
    const read = executed.some(e => e.toolName === "read" && JSON.stringify(e.content).includes(marker));
    const pass = result.status === "answered" && result.answer.includes(marker) &&
      result.answer.includes(filename) && result.answer.includes(label) && list && read && correlated;
    const evidence = executed.map(e => ({toolName:e.toolName,frozenCallId:e.frozenCallId,inputHash:e.inputHash,invocationId:e.invocationId}));
    const report = { pass, node: process.version, platform: process.platform, arch: process.arch, model,
      runId: run.id, status: result.status, settlement: result.settlement, committedResponses: result.accounting.committedResponses, usage: result.usage,
      list, read, correlated, markerMatches: result.answer.includes(marker), filenameMatches: result.answer.includes(filename),
      historyMatches: result.answer.includes(label), evidence, toolResults: results, answer: result.answer,
      exposure: result.exposure, elapsedMs: Math.round(performance.now() - started),
    };
    const reportPath = path.join(root, "report.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ ...report, answer: undefined, evidence, toolResults: undefined, exposure: undefined, report: reportPath }));
    if (!pass) process.exitCode = 1;
  } finally {
    clearTimeout(timer); finishAgentRunControl(run.id, lease.leaseId);
    clearHarnessRegistry(); resetDatabaseClients();
  }
}
main().catch(e => { console.error("Durable governance smoke failed:", e instanceof Error ? e.name : "Unknown error"); process.exitCode = 1; });
