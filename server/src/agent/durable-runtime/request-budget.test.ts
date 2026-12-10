import fs from "node:fs";
import { expect, test, vi } from "vitest";
import { createModels } from "pi-ai-durable";
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "pi-ai-durable/providers/faux";
import { createRegistry, defineExtension, defineTool, defineSignal, configure, GenerationTask, hook, SubmissionSettled, ToolTask, type Harness, type ConversationId, type TaskId, type HookApi } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT as ctx, type Context } from "@earendil-works/chord/context";
import { obj, str } from "@earendil-works/pi-schema";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { openDurableCandidate } from "./session";
import { admitConversationRequest, bindConversationRequestBudget, ConversationRequestBudgetDoc } from "./request-budget";

const runId = "g09b-fixture";
const owner = { userId: 1, runId };
const signal = defineSignal({ name: "mira.test.request-budget.park", version: 1, schema: obj({ value: str() }) });
const policy = { softRequests: 1, reportAt: 2, graceRequests: 1 };
const binding = (requestId: string, isMain = false) => ({
  runId, requestId, policy: isMain ? { softRequests: 5, reportAt: 7, graceRequests: 2 } : policy,
});
const toolTurn = (name: string, id: string, args = {}) =>
  fauxAssistantMessage(fauxToolCall(name, args, { id }), { stopReason: "toolUse" });

/** Native abort joins the active invocation, so a hook must not await that
 * join. Wait for Pi's own committed abort signal instead. This experiment
 * tests the normal path; it is not a production dispatch fence. */
async function interrupt(harness: Harness, api: HookApi, context: Context) {
  const abortSignal = context.abortSignal;
  if (!abortSignal) throw Error("Native invocation signal unavailable.");
  const stopped = new Promise<void>(resolve => {
    if (abortSignal.aborted) resolve();
    else abortSignal.addEventListener("abort", () => resolve(), { once: true });
  });
  const operation = harness.abortTask(api.taskId, ctx);
  await Promise.race([stopped, operation]);
  abortSignal.throwIfAborted();
  throw Error("Native abort did not signal the request.");
}

test("native owned Main and two Children use distinct frozen admissions through retry, park, reopen and local exhaustion", async () => {
  const storageRoot = createTimestampedTestArtifactPath("g09b", "session");
  const main = fauxProvider({ provider: "g09b-main" });
  const child = fauxProvider({ provider: "g09b-child" });
  const models = createModels();
  models.setProvider(main.provider); models.setProvider(child.provider);
  const model = { provider: "g09b-main", modelId: main.getModel().id };
  const childModel = { provider: "g09b-child", modelId: child.getModel().id };
  main.setResponses([
    toolTurn("spawn", "a", { name: "first" }),
    messages => {
      expect(JSON.stringify(messages.messages)).toContain("child:unanswered:aborted");
      return toolTurn("spawn", "b", { name: "second" });
    },
    messages => {
      expect(JSON.stringify(messages.messages)).toContain("child:done");
      return fauxAssistantMessage("Main finished.");
    },
  ]);
  child.setResponses([
    // Actual Pi retry within a generation: a new attempt on the same task.
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "503 Service Unavailable" }),
    toolTurn("park", "park-a"),
    toolTurn("park", "park-b"),
    // The first Child is exhausted before its fourth dispatch. The next
    // scripted response belongs to the second Child's independent quota.
    fauxAssistantMessage("Second child finished."),
  ]);
  const admitted: { conversationId: ConversationId; key: string; phase: string }[] = [];
  const exhausted: ConversationId[] = [];
  const reports: unknown[] = [];
  let harness: Harness;
  let effects = 0;
  const park = defineTool({
    name: "park", description: "Fixture operation gated by a native signal.",
    parameters: obj({}), replay: "safe",
    async execute() { effects++; return { output: [{ type: "text", text: "Fixture completed." }] }; },
  });
  const childExtension = defineExtension({
    name: "g09b.child", tools: [park],
    hooks: [hook(ToolTask, {
      async beforeTool(call, api, context) {
        if (call.name === "park" && !(await api.readSignal(signal, call.id, context)))
          return { sleep: { signals: [signal.key(call.id)] } };
        return undefined;
      },
    })],
  });
  const budgetExtension = defineExtension({
    name: "g09b.counter",
    hooks: [hook(GenerationTask, {
      async beforeRequest(_request, api, context) {
        const state = await harness.snapshot(ConversationRequestBudgetDoc, api.conversationId, context);
        if (!state?.binding) throw Error("Fixture missing budget.");
        const b = state.binding;
        const result = await admitConversationRequest(harness, api, context, b);
        if (result.kind === "exhausted") {
          exhausted.push(api.conversationId);
          return interrupt(harness, api, context);
        }
        expect(result.kind).toBe("admitted");
        const duplicate = await admitConversationRequest(harness, api, context, b);
        expect(duplicate.kind).toBe("duplicate");
        expect(duplicate.key).toBe(result.key);
        admitted.push({ conversationId: api.conversationId, key: result.key, phase: result.decision.phase });
        return undefined;
      },
    })],
  });
  const spawn = defineTool({
    name: "spawn", description: "Fixture native owned child.", parameters: obj({ name: str() }), replay: "safe",
    async execute(args, api, context) {
      const found = await api.commit(async tx => (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0], context);
      if (found) {
        const settled = await api.readSignal(SubmissionSettled, "child", context);
        if (settled?.kind !== "value") return { kind: "sleep", signals: [SubmissionSettled.key("child")] };
        const outcome = settled.value;
        return { output: [{ type: "text", text: "child:" + outcome.status + (outcome.status === "unanswered" ? ":" + outcome.reason : "") }] };
      }
      const requestId = "child:" + api.taskId;
      const id = await api.commit(async tx => {
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        await configure(tx, created.id, {
          model: childModel, extensions: [budgetExtension, childExtension],
          maxTurns: null, compaction: { enabled: false },
        });
        return created.id;
      }, context);
      const conversation = await api.conversation(id, context);
      if (!conversation) throw Error("Missing native Child.");
      await api.commit(tx => bindConversationRequestBudget(tx, id, binding(requestId)), context);
      await conversation.submit({ type: "input", requestId, content: args.name, notify: { taskId: api.taskId, key: "child" } }, context);
      return { kind: "sleep", signals: [SubmissionSettled.key("child")] };
    },
  });
  const mainExtension = defineExtension({ name: "g09b.main", tools: [spawn] });
  async function open() {
    const registry = createRegistry();
    for (const ext of [budgetExtension, mainExtension, childExtension]) registry.install(ext);
    const session = await openDurableCandidate({ owner, storageRoot, models, model, registry,
      settings: { toolExecution: "sequential", retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 } },
      onReport: report => reports.push(report),
    });
    harness = session.harness;
    return session;
  }
  let session = await open();
  try {
    const root = session.conversation;
    await root.configure({ extensions: [budgetExtension, mainExtension], maxTurns: null, compaction: { enabled: false } }, ctx);
    await root.commit(tx => bindConversationRequestBudget(tx, root.id, binding(runId, true)), ctx);
    const submission = await root.submit({ type: "input", requestId: runId, content: "Run two children." }, ctx);
    async function parked() {
      let task: TaskId | undefined;
      await vi.waitFor(async () => {
        const tasks = (await harness.inspect(ctx)).tasks;
        const parked = tasks.find(t => t.record.kind === "pi.tool" && t.record.state.status === "sleeping" && t.record.conversationId !== root.id);
        expect(parked).toBeDefined();
        task = parked!.record.id;
      }, { timeout: 5000, interval: 15 });
      return task!;
    }
    const firstPark = await parked();
    const firstChild = (await harness.getTask(firstPark, ctx))!.conversationId;
    const saved = await harness.snapshot(ConversationRequestBudgetDoc, firstChild, ctx);
    expect(Object.keys(saved!.admissions)).toHaveLength(2);
    const firstKeys = Object.keys(saved!.admissions);
    expect(firstKeys[0].split(":")[0]).toBe(firstKeys[1].split(":")[0]);
    expect(firstKeys.map(k => k.split(":")[1])).toEqual(["1", "2"]);
    expect(main.state.callCount).toBe(1); expect(child.state.callCount).toBe(2);
    expect(effects).toBe(0);
    expect(harness.wake()).toEqual({ active: false });
    await session.close();
    session = await open();
    expect(await harness.snapshot(ConversationRequestBudgetDoc, firstChild, ctx)).toEqual(saved);
    const reopened = await harness.submission(submission.id, ctx);
    expect(reopened).toBeDefined();
    // A changed frozen policy must not reset the existing allowance.
    await expect(harness.commit(tx => bindConversationRequestBudget(tx, firstChild,
      { ...saved!.binding!, policy: { ...policy, graceRequests: 9 } }), ctx)).rejects.toThrow(/binding changed/);
    expect(await harness.snapshot(ConversationRequestBudgetDoc, firstChild, ctx)).toEqual(saved);
    await new Promise(r => setTimeout(r, 100));
    expect(child.state.callCount).toBe(2);
    expect(await harness.signal(firstPark, signal, "park-a", { value: "go" }, ctx)).toBe("delivered");
    let secondPark: TaskId | undefined;
    await vi.waitFor(async () => {
      secondPark = (await harness.inspect(ctx)).tasks.find(t => t.record.kind === "pi.tool" &&
        t.record.conversationId === firstChild && t.record.state.status === "sleeping" && t.record.id !== firstPark)?.record.id;
      expect(secondPark).toBeDefined();
    }, { timeout: 5000, interval: 15 });
    expect(effects).toBe(1);
    expect(await harness.signal(secondPark!, signal, "park-b", { value: "go" }, ctx)).toBe("delivered");
    expect((await reopened!.wait(ctx)).status).toBe("done");
    await session.conversation.waitForIdle(ctx);
    const rows = await harness.commit(tx => tx.scanConversations({}, 10), ctx);
    const children = rows.items.filter(c => c.owner);
    expect(children).toHaveLength(2);
    const second = children.find(c => c.id !== firstChild)!;
    expect(exhausted).toEqual([firstChild]);
    expect(Object.keys((await harness.snapshot(ConversationRequestBudgetDoc, firstChild, ctx))!.admissions)).toHaveLength(3);
    expect(Object.keys((await harness.snapshot(ConversationRequestBudgetDoc, second.id, ctx))!.admissions)).toHaveLength(1);
    expect(Object.keys((await harness.snapshot(ConversationRequestBudgetDoc, root.id, ctx))!.admissions)).toHaveLength(3);
    expect(admitted.filter(a => a.conversationId === firstChild).map(a => a.phase)).toEqual(["normal", "remind", "report"]);
    expect(main.state.callCount).toBe(3); expect(child.state.callCount).toBe(4);
    expect(effects).toBe(2); expect(reports).toEqual([]);
    expect((await harness.inspect(ctx)).tasks).toEqual([]);
  } finally {
    await session.close();
    fs.rmSync(storageRoot, { recursive: true, force: true });
  }
}, 20000);

test("native Generation hook error is advisory, not a dispatch gate", async () => {
  const storageRoot = createTimestampedTestArtifactPath("g09b", "hook-error");
  const model = fauxProvider({ provider: "g09b-advisory" });
  model.setResponses([fauxAssistantMessage("Actual model call.")]);
  const models = createModels(); models.setProvider(model.provider);
  const registry = createRegistry();
  const extension = defineExtension({ name: "g09b.advisory", hooks: [hook(GenerationTask, {
    beforeRequest() { throw Error("fixture hook failure"); },
  })] });
  registry.install(extension);
  const reports: unknown[] = [];
  const session = await openDurableCandidate({ owner, storageRoot, models, model: { provider: "g09b-advisory", modelId: model.getModel().id }, registry,
    onReport: report => reports.push(report),
  });
  try {
    await session.conversation.configure({ extensions: [extension], compaction: { enabled: false } }, ctx);
    const submission = await session.conversation.submit({ type: "input", requestId: runId, content: "Fixture." }, ctx);
    expect((await submission.wait(ctx)).status).toBe("done");
    expect(model.state.callCount).toBe(1);
    expect(reports).toHaveLength(1);
    await expect(session.conversation.commit(tx => bindConversationRequestBudget(tx, session.conversation.id, binding(runId)), ctx)).rejects.toThrow(/after native admission/);
    expect(await session.harness.snapshot(ConversationRequestBudgetDoc, session.conversation.id, ctx)).toBeUndefined();
  } finally {
    await session.close(); fs.rmSync(storageRoot, { recursive: true, force: true });
  }
}, 10000);

test.each([1, null])("native maxTurns=%s and report tool restriction use distinct native contracts", async (maxTurns) => {
  const storageRoot = createTimestampedTestArtifactPath("g09b", "report-interface");
  const provider = fauxProvider({ provider: "g09b-report" });
  const models = createModels(); models.setProvider(provider.provider);
  let executed = 0, rounds = 0;
  const reports: unknown[] = [];
  const marker = "FIXTURE_REPORT_ONLY";
  const action = defineTool({
    name: "fixture_action", description: "Synthetic side effect.", parameters: obj({}),
    async execute() { executed++; return { output: [{ type: "text", text: "done" }] }; },
  });
  let harness: Harness;
  const extension = defineExtension({
    name: "g09b.report-probe", tools: [action],
    hooks: [hook(GenerationTask, {
      async afterTools(_assistant, _results, api, context) {
        if (++rounds === 1) await harness.commit(tx => configure(tx, api.conversationId, { modelTools: [] }), context);
      },
      beforeRequest(request, _api, context) {
        if (rounds === 0) return undefined;
        return { messages: [...request.messages, { role: "system", content: marker, timestamp: Date.now() }] };
      },
    })],
  });
  provider.setResponses([
    toolTurn("fixture_action", "allowed"),
    input => {
      expect(input.messages.some(m => m.role === "system" && m.content === marker)).toBe(true);
      // Deliberately ignore the native tool filter. Pi must not execute it.
      return toolTurn("fixture_action", "unoffered");
    },
    () => fauxAssistantMessage("Report finished."),
  ]);
  const registry = createRegistry(); registry.install(extension);
  const session = await openDurableCandidate({ owner, storageRoot, models, model: { provider: "g09b-report", modelId: provider.getModel().id }, registry,
    onReport: report => reports.push(report),
  });
  harness = session.harness;
  try {
    await session.conversation.configure({ extensions: [extension], maxTurns, compaction: { enabled: false } }, ctx);
    const submission = await session.conversation.submit({ type: "input", requestId: runId, content: "Fixture." }, ctx);
    const outcome = await submission.wait(ctx);
    expect(executed).toBe(1);
    if (maxTurns === 1) {
      expect(outcome).toMatchObject({ status: "unanswered", reason: "turn_limit" });
      expect(provider.state.callCount).toBe(1);
    } else {
      expect(outcome.status).toBe("done");
      expect(provider.state.callCount).toBe(3);
      const entries = (await session.conversation.context(ctx)).entries;
      expect(entries.some(e => e.model?.some(m => m.role === "toolResult" && m.toolCallId === "unoffered" && m.isError))).toBe(true);
      // Request-only prompt is not a fabricated persisted user instruction.
      expect(JSON.stringify(entries)).not.toContain(marker);
    }
    expect(reports).toEqual([]);
  } finally {
    await session.close(); fs.rmSync(storageRoot, { recursive: true, force: true });
  }
}, 10000);

test.each(["missing-extension","missing-document"] as const)("C dispatch fails closed with %s",async(mode)=>{
  const {createRequestBudgetRuntime}=await import("./request-budget-runtime");
  const storageRoot=createTimestampedTestArtifactPath("g09c","dispatch-fence");
  const provider=fauxProvider({provider:"g09c-fence"});
  provider.setResponses([fauxAssistantMessage("Must not dispatch.")]);
  const models=createModels();models.setProvider(provider.provider);
  const budget=createRequestBudgetRuntime(runId,policy,models);
  const registry=createRegistry();registry.install(budget.extension);
  const reports:unknown[]=[];
  const session=await openDurableCandidate({owner,storageRoot,models:budget.models,model:{provider:"g09c-fence",modelId:provider.getModel().id},registry,onReport:r=>reports.push(r)});
  const root=session.conversation;
  budget.attach(session.harness,root.id);
  try{
    await root.configure({extensions:mode==="missing-extension"?[]:[budget.extension],maxTurns:null,compaction:{enabled:false}},ctx);
    if(mode==="missing-extension")await root.commit(tx=>budget.bind(tx,root.id,runId),ctx);
    const submission=await root.submit({type:"input",requestId:runId,content:"Fixture"},ctx);
    const outcome=await submission.wait(ctx);
    expect(outcome.status).toBe("unanswered");expect(provider.state.callCount).toBe(0);
    await root.waitForIdle(ctx);
    await vi.waitFor(()=>expect(reports.length).toBeGreaterThan(0));
    expect((await session.harness.inspect(ctx)).tasks).toEqual([]);
  }finally{await session.close();fs.rmSync(storageRoot,{recursive:true,force:true});}
},10000);
