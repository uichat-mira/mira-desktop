import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { agentGraph, langGraphAgent } from "../graph/index";
import { piAgentLoop } from "../pi-loop";
import { resolveAgentRuntimeName } from "../runtime";
import type { AgentGraphInput, AgentGraphOutput } from "../types";

const initialOverride = process.env.MIRA_AGENT_RUNTIME;

afterEach(() => {
  vi.restoreAllMocks();
  if (initialOverride === undefined) delete process.env.MIRA_AGENT_RUNTIME;
  else process.env.MIRA_AGENT_RUNTIME = initialOverride;
});

test("Durable is the implicit default across test, dev and production environments", () => {
  for (const NODE_ENV of ["test", "development", "production", undefined]) {
    assert.equal(resolveAgentRuntimeName({ NODE_ENV }), "durable");
  }
  assert.equal(resolveAgentRuntimeName({
    NODE_ENV: "test", MIRA_AGENT_RUNTIME: " pi_loop ",
  }), "pi_loop");
  assert.equal(resolveAgentRuntimeName({
    NODE_ENV: "production", MIRA_AGENT_RUNTIME: " LANGGRAPH ",
  }), "langgraph");
});

test("the historical facade dispatches only by explicit opt-in, never under the Durable default", async () => {
  const output = { status: "completed" } as AgentGraphOutput;
  const pi = vi.spyOn(piAgentLoop, "run").mockResolvedValue(output);
  const legacy = vi.spyOn(langGraphAgent, "run").mockResolvedValue(output);
  const input = { runId: "runtime-selector-no-persisted-run" } as AgentGraphInput;

  delete process.env.MIRA_AGENT_RUNTIME;
  await assert.rejects(agentGraph.run(input),/does not admit legacy/);
  assert.equal(pi.mock.calls.length,0);
  assert.equal(legacy.mock.calls.length,0);
  process.env.MIRA_AGENT_RUNTIME = "pi_loop";
  assert.equal(await agentGraph.run(input), output);
  assert.equal(pi.mock.calls.length, 1);
  assert.equal(legacy.mock.calls.length, 0);

  process.env.MIRA_AGENT_RUNTIME = "langgraph";
  assert.equal(await agentGraph.run(input), output);
  assert.equal(pi.mock.calls.length, 1);
  assert.equal(legacy.mock.calls.length, 1);
});

test("explicit Durable Host cannot dispatch through either historical execution engine",async()=>{
  process.env.MIRA_AGENT_RUNTIME="durable";
  assert.equal(resolveAgentRuntimeName(),"durable");
  const pi=vi.spyOn(piAgentLoop,"run"),legacy=vi.spyOn(langGraphAgent,"run");
  await assert.rejects(agentGraph.run({runId:"native-host"} as AgentGraphInput),/does not admit legacy/);
  assert.equal(pi.mock.calls.length,0);assert.equal(legacy.mock.calls.length,0);
});


test("invalid explicit Host runtime configuration never dispatches to a historical engine", async () => {
  const pi = vi.spyOn(piAgentLoop, "run");
  const legacy = vi.spyOn(langGraphAgent, "run");
  for (const value of ["", "   ", "durabl", "unknown"]) {
    assert.throws(() => resolveAgentRuntimeName({ MIRA_AGENT_RUNTIME: value }), /Invalid MIRA_AGENT_RUNTIME/);
    process.env.MIRA_AGENT_RUNTIME = value;
    await assert.rejects(agentGraph.run({ runId: "invalid-host-runtime" } as AgentGraphInput), /Invalid MIRA_AGENT_RUNTIME/);
  }
  assert.equal(pi.mock.calls.length, 0);
  assert.equal(legacy.mock.calls.length, 0);
});
