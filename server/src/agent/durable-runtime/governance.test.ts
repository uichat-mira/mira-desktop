import {
  clearExternalMcpServers, connectExternalMcpServer, createExternalMcpServer,
  discoverExternalMcpServer, initializeExternalMcpDatabase, updateExternalMcpAccess,
} from "@/mcp/external";
import { connectorSummary } from "@/mcp/client";
import { createWenshuBuiltin } from "@/wenshu/builtin";
import { randomBytes } from "node:crypto";
import { AtlasHost, atlasDatabasePath } from "@/atlas/host";
import { AtlasModelSettings } from "@/atlas/model-config";
import { createAtlasBuiltin } from "@/atlas/builtin";
import { createLocalLoginAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { getSqlite } from "@/db";
import { withLocalChujieAuthority } from "@/services/chujie-observation.service";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import { externalMcpModelName } from "@/mcp/external-tool-adapter";
import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { createModels } from "pi-ai-durable";
import { createRegistry, GenerationTask } from "@earendil-works/pi-durable";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "pi-ai-durable/providers/faux";
import { clearHarnessRegistry, registerTool, unregisterTool } from "@/harness/registry";
import { clearHarnessInvocations, getHarnessInvocation } from "@/harness/invocations";
import { writeTool } from "@/tools/native/write.tool";
import { readTool } from "@/tools/native/read.tool";
import { listTool } from "@/tools/native/list.tool";
import { editTool } from "@/tools/native/edit.tool";
import { initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { threadService } from "@/services/thread.service";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
import { agentRunStore, configureAgentRunPersistence } from "../run-store";
import { startAgentRunControlLease, finishAgentRunControl } from "../run-control";
import { createAgentGoal } from "../run-goal";
import { createDurableHostContext, type DurableHostRequest } from "./host-context";
import { runPreparedDurableMain } from "./candidate";
import { createDurableGovernance } from "./governance";
import { parseDurablePublicFrame, type DurablePublicFrame } from "@ui-chat-mira/core/durable-events";
import { projectDurableExposure, prepareDurableContext } from "./capability-projection";
import { resolveCoreCapabilityScope } from "@/harness/core-capability-scope";
import { resolveHarnessToolExposure } from "@/harness/exposure-core";
import { withWorkbenchMetadata } from "@/tools/workbench-metadata";
import { listToolDefinitions } from "@/harness/registry";
import * as registryModule from "@/harness/registry";
import * as environmentModule from "@/harness/environment";
import * as profilesModule from "@/harness/profiles";
import { registerToolRuntimeReadiness } from "@/harness/runtime-readiness";
import { createProviderVisibleInputSchema } from "@/tools/core/provider-visible-schema";
import { globTool } from "@/tools/native/glob.tool";
import { writeTool } from "@/tools/native/write.tool";
import { webSearchTool } from "@/tools/native/web-search.tool";
import { webFetchTool } from "@/tools/native/web-fetch.tool";
import { terminalTool } from "@/tools/native/terminal-session.tool";
import { createComputerUseBrowserTools } from "@/tools/native/browser-tools.tool";
import type { AgentToolExposureState } from "../types";
import type { Model } from "pi-ai-durable";

let root: string;
const priorDb = process.env.DATABASE_URL;
const tools = [readTool, listTool, editTool];
const marker = "MIRA-078-FIXTURE";
beforeEach(() => {
  root = createTimestampedTestArtifactPath("durable", "governance");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "note.txt"), marker);
  process.env.DATABASE_URL = "file:" + path.join(root, "application.sqlite");
  resetDatabaseClients();
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase();
  initializeRoleDatabase(); initializeThreadDatabase();
  agentRunStore.clear();
  configureAgentRunPersistence({
    create: run => { agentRunRepository.createPersistedRun(run); },
    get: agentRunRepository.get.bind(agentRunRepository),
    update: agentRunRepository.update.bind(agentRunRepository),
  });
  clearHarnessRegistry(); clearHarnessInvocations();
  tools.forEach(tool => registerTool(tool));
});
afterEach(() => {
  configureAgentRunPersistence(undefined); agentRunStore.clear();
  resetDatabaseClients(); clearHarnessInvocations(); clearHarnessRegistry();
  if (priorDb === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = priorDb;
  fs.rmSync(root, { recursive: true, force: true });
});

function exposure(visible: string[], ready: string[], eligible = visible): AgentToolExposureState {
  return {
    exposedTools: ready, eligibleTools: eligible,
    toolMeta: tools.filter(t => visible.includes(t.definition.id)).map(({ definition: d }) => ({
      toolId: d.id, title: d.title, description: d.description, domain: d.domain,
      source: d.source, capabilities: d.capabilities,
      ...(ready.includes(d.id) ? { inputSchema: d.inputSchema } : {}),
    })),
  };
}
const call = (id: string, name: string, args: Record<string, unknown>) =>
  fauxToolCall(name, args, { id });
const turn = (...calls: ReturnType<typeof call>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
const toolResults = (result: Awaited<ReturnType<typeof runPreparedDurableMain>>) =>
  result.entries.flatMap(e => e.model ?? []).filter(m => m.role === "toolResult");

async function run(
  view: AgentToolExposureState,
  responses: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
  mutateInput?: (input: DurableHostRequest) => DurableHostRequest,
  vision=false,
  prepare: Parameters<typeof runPreparedDurableMain>[3] = async () => ({toolExposure: view}),
  token?: string,
  childResponses?: Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0],
  skills = false,
) {
  const faux = fauxProvider({models:[{id:"faux-1",input:vision?["text","image"]:["text"]}]});
  const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses(responses);
  const child = fauxProvider({provider:"fixture-agentTask"});
  if(childResponses) {
    models.setProvider(child.provider);
    child.setResponses(childResponses);
  }
  const model = { provider: "faux", modelId: "faux-1" };
  const sourceModel: Model<"openai-completions"> = {
    ...faux.getModel(), api: "openai-completions", input: vision?["text","image"]:["text"],
  } as Model<"openai-completions">;
  const messages = [{ role: "user" as const, content: "Inspect the workspace." }];
  const thread = threadService.createThread({ userId: 1, title: "Durable tool fixture" });
  const goal = createAgentGoal(messages[0].content);
  const owner = agentRunStore.create({ userId: 1, threadId: thread.id, goal, runtimeInput: { messages, workspaceRoot: root } });
  agentRunStore.update(owner.id, { status: "running" });
  const lease = startAgentRunControlLease(owner.id);
  const input: DurableHostRequest = { runId: owner.id, runControlLeaseId: lease.leaseId, userId: 1, threadId: thread.id, goal, messages, workspaceRoot: root };
  const frames: DurablePublicFrame[] = [];
  try {
    const execute = () => runPreparedDurableMain(mutateInput?.(input) ?? input,
      { storageRoot: path.join(root, "durable"), maxTurns: 8, skills, child:!!childResponses, onPublicEvent: frame => frames.push(frame) },
      { models, model, sourceModel, ...(childResponses ? {childModel:{provider:"fixture-agentTask",modelId:child.getModel().id}} : {}) }, prepare);
    const result = token ? await withLocalChujieAuthority({ token, userId: 1, threadId: thread.id }, execute) : await execute();
    return { result, owner, faux, frames };
  } finally { finishAgentRunControl(owner.id, lease.leaseId); }
}

test("native search loads a full deferred schema only next round; guessed same-batch call cannot execute", async () => {
  const {result,owner}=await run(exposure(["edit","read"],["read"]),[
    ctx=>{
      const offered=ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name);
      expect(offered).toContain("tool_search");expect(offered).toContain("read");expect(offered).not.toContain("edit");
      return turn(call("search","tool_search",{query:"edit file replace text"}),call("guess","edit",{path:"note.txt",edits:[{oldText:marker,newText:"BAD"}]}));
    },
    ctx=>{
      expect(ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name)).toContain("edit");
      expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
      return turn(call("read-1","read",{path:"note.txt"}));
    },
    fauxAssistantMessage(marker)
  ]);
  expect(result.status).toBe("answered");
  expect(result.accounting.committedResponses).toBe(3);
  const records=toolResults(result);
  expect(records).toHaveLength(3);
  expect(records[0]).toMatchObject({toolName:"tool_search",isError:false,details:{loaded:["edit"]}});
  expect(records[0].details).not.toHaveProperty("frozenCallId");
  expect(records[1].isError).toBe(true);
  expect(records[2].details).toMatchObject({runId:owner.id,status:"completed",toolId:"read",frozenCallId:expect.any(String),inputHash:expect.any(String),invocationId:expect.any(String)});
  expect(JSON.stringify(records[2].content)).toContain(marker);
  const {BACKGROUND_CONTEXT}=await import("@earendil-works/chord/context");
  const {openDurableCandidate}=await import("./session");
  const faux=fauxProvider(),models=createModels();models.setProvider(faux.provider);
  const reopened=await openDurableCandidate({storageRoot:path.join(root,"durable"),owner:{userId:1,runId:owner.id},model:{provider:"faux",modelId:"faux-1"},models});
  try{
    const entries=(await reopened.conversation.context(BACKGROUND_CONTEXT)).entries;
    expect(entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult")).toEqual(records);
  }finally{await reopened.close();}
},20000);

test("revoked deferred tools cannot be returned by native search",async()=>{
  const {result}=await run(exposure(["read","edit"],["read"]),[
    ()=>{unregisterTool("edit");return turn(call("search","tool_search",{query:"edit file"}));},
    ctx=>{
      const sections=Object.assign({},...ctx.messages.filter(m=>m.role==="system").map(m=>m.sections??{}));
      expect(sections.capabilities).not.toContain("Workspace Edit");
      expect(sections.capabilities).toContain("Workspace Lookup");
      return fauxAssistantMessage("Unavailable.");
    }
  ]);
  expect(toolResults(result)[0]).toMatchObject({details:{loaded:[]}});
  expect(toolResults(result).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(0);
},20000);

test("unregistered, invisible, ineligible and invalid schema calls never invoke", async () => {
  const { result } = await run(exposure(["read", "edit"], ["read", "edit"], ["read", "list"]), [
    turn(call("unknown", "not_registered", {}), call("hidden", "list", {}),
      call("ineligible", "edit", { path: "note.txt", edits: [] }), call("invalid", "read", {})),
    fauxAssistantMessage("Unable to invoke."),
  ]);
  expect(toolResults(result)).toHaveLength(4);
  expect(toolResults(result).every(r => r.isError)).toBe(true);
  expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe(marker);
}, 20_000);

test("missing approval blocks only that invocation; later authorized tools and native answer survive", async () => {
  const { result, owner } = await run(exposure(["edit", "read"], ["edit", "read"]), [
    turn(call("approval", "edit", { path: "note.txt", edits: [{ oldText: marker, newText: "CHANGED" }] }),
      call("after", "read", { path: "note.txt" })),
    ctx => {
      const results=ctx.messages.filter(m=>m.role==="toolResult");
      expect(results.map(m=>[m.toolCallId,m.isError])).toEqual([["approval",true],["after",false]]);
      return fauxAssistantMessage("The edit was not approved. Current file: "+marker);
    },
  ]);
  expect(result.status).toBe("answered");
  expect(result.answer).toContain(marker);
  expect(toolResults(result)[0].details).toMatchObject({ nativeCallId: "approval", status: "blocked" });
  expect(toolResults(result)[0].details).toHaveProperty("frozenCallId");
  expect(agentRunRepository.get(owner.id)?.pendingApproval).toBeUndefined();
  expect(fs.readFileSync(path.join(root, "note.txt"), "utf8")).toBe(marker);
}, 20_000);

test("registry revocation after disclosure does not grant execution", async () => {
  const { result } = await run(exposure(["read"], ["read"]), [
    () => { unregisterTool("read"); return turn(call("revoked", "read", { path: "note.txt" })); },
    fauxAssistantMessage("Revoked."),
  ]);
  expect(toolResults(result)[0].isError).toBe(true);
  expect(toolResults(result).filter(m=>(m.details as {status?:string}|undefined)?.status==="completed")).toHaveLength(0);
}, 20_000);

test("foreign owner and supplied approval cannot adopt a run", async () => {
  await expect(run(exposure(["read"], ["read"]), [], input => ({ ...input, userId: 2 }))).rejects.toThrow("fresh, owned");
  await expect(run(exposure(["read"], ["read"]), [], input => ({ ...input,
    approvedInvocations: [{ toolId: "read", input: { path: "note.txt" }, inputHash: "forged", approvalId: "forged", approvedAt: new Date().toISOString() }],
  }))).rejects.toThrow("fresh, owned");
});

test.each([true,false])("native read image preserves private pixels only for vision=%s",async vision=>{
  const png=await sharp({create:{width:48,height:48,channels:3,background:"red"}}).png().toBuffer();
  fs.writeFileSync(path.join(root,"fixture.png"),png);
  const {result,owner,faux}=await run(exposure(["read"],["read"]),[
    turn(call("image","read",{path:"fixture.png"})),
    ctx=>{
      const m=ctx.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="image");
      expect(m?.role).toBe("toolResult");
      if(m?.role!=="toolResult")throw Error("Missing native result");
      expect(m.content.some(b=>b.type==="image")).toBe(vision);
      expect(m.isError).toBe(!vision);
      if(!vision)expect(JSON.stringify(m.content)).toContain("does not support image input");
      return fauxAssistantMessage("Finished.");
    }
  ],undefined,vision);
  const m=toolResults(result)[0];
  expect(m.content.some(b=>b.type==="image")).toBe(vision);
  expect(JSON.stringify(m.details)).not.toContain(png.toString("base64"));
  const {BACKGROUND_CONTEXT}=await import("@earendil-works/chord/context");
  const {openDurableCandidate}=await import("./session");
  const models=createModels();models.setProvider(faux.provider);
  const reopened=await openDurableCandidate({storageRoot:path.join(root,"durable"),owner:{userId:1,runId:owner.id},model:{provider:"faux",modelId:"faux-1"},models});
  try{
    const entries=(await reopened.conversation.context(BACKGROUND_CONTEXT)).entries;
    expect(entries.flatMap(e=>e.model??[]).filter(m=>m.role==="toolResult")).toEqual([m]);
  }finally{await reopened.close();}
},20000);

test("stable tool registrations are reused until the published governed scope shrinks", async () => {
  const state = createDurableHostContext({
    runId: "stable-registration-run", runControlLeaseId: "stable-registration-lease",
    userId: 1, threadId: "stable-registration-thread", goal: createAgentGoal("Inspect."),
    messages: [{ role: "user", content: "Inspect." }], workspaceRoot: root,
  });
  state.toolExposure = exposure(["read", "edit"], ["read", "edit"]);
  const registry = createRegistry();
  const governance = createDurableGovernance(state, false, ["read"], registry);
  let publications = 0;
  registry.subscribe(() => { publications += 1; });

  const name = "mira.governed-main";
  const tools = () => registry.snapshot().extension(name)!.tools!;
  const afterTools = governance.extension.hooks!.find(hook => hook.task === GenerationTask.definition.name)!
    .handlers as { afterTools?: () => unknown };
  const read = tools().find(tool => tool.name === "read")!;
  expect(tools().map(tool => tool.name)).toEqual(["tool_search", "read", "edit"]);

  await afterTools.afterTools?.();
  expect(publications).toBe(0);
  expect(tools().find(tool => tool.name === "read")).toBe(read);

  unregisterTool("edit");
  await afterTools.afterTools?.();
  expect(publications).toBe(1);
  expect(tools().map(tool => tool.name)).toEqual(["read"]);
  expect(tools()[0]).toBe(read);

  await afterTools.afterTools?.();
  expect(publications).toBe(1);
}, 20_000);

test("capability sections reuse the run-local catalog instead of re-projecting it per request", async () => {
  const state = createDurableHostContext({
    runId: "section-catalog-run", runControlLeaseId: "section-catalog-lease",
    userId: 1, threadId: "section-catalog-thread", goal: createAgentGoal("Inspect."),
    messages: [{ role: "user", content: "Inspect." }], workspaceRoot: root,
  });
  state.toolExposure = exposure(["read", "edit"], ["read", "edit"]);
  const definitionsSpy = vi.spyOn(registryModule, "listToolDefinitions");
  const environmentSpy = vi.spyOn(environmentModule, "getHarnessEnvironmentSnapshot");
  const profilesSpy = vi.spyOn(profilesModule, "resolveHarnessCapabilityProfiles");
  try {
    const governance = createDurableGovernance(state);
    const sections = governance.extension.sections!;
    const capabilities = sections.find(section => section.key === "capabilities")!;
    const environment = sections.find(section => section.key === "environment")!;
    const catalog = {
      definitions: definitionsSpy.mock.calls.length,
      environment: environmentSpy.mock.calls.length,
      profiles: profilesSpy.mock.calls.length,
    };
    expect(catalog.definitions).toBeGreaterThan(0);
    expect(catalog.environment).toBeGreaterThan(0);
    expect(catalog.profiles).toBeGreaterThan(0);
    const input = { agent: { tools: [{ name: "read" }, { name: "edit" }], deferred: [] } } as never;
    for (let request = 0; request < 5; request += 1) {
      expect(await capabilities.render(input, {} as never)).toContain("Workspace Lookup");
      expect(await environment.render(input, {} as never)).toContain(`Workspace root: ${root}`);
    }
    expect(definitionsSpy.mock.calls.length).toBe(catalog.definitions);
    expect(environmentSpy.mock.calls.length).toBe(catalog.environment);
    expect(profilesSpy.mock.calls.length).toBe(catalog.profiles);
  } finally {
    definitionsSpy.mockRestore();
    environmentSpy.mockRestore();
    profilesSpy.mockRestore();
  }
}, 20_000);

test("all eligible members of authored core capabilities are initially offered by Pi, without a second per-tool list", () => {
  for (const tool of [globTool, writeTool, webSearchTool, webFetchTool, terminalTool, ...createComputerUseBrowserTools({} as never)]) registerTool(tool);
  const definitions = listToolDefinitions();
  const scope = resolveCoreCapabilityScope(definitions);
  expect(scope.profileIds).toEqual(expect.arrayContaining(["workspace_lookup", "workspace_edit", "web", "browser", "terminal_execution"]));
  const eligible = definitions.map(d => d.id).filter(id => id !== "edit");
  const view = projectDurableExposure(eligible);
  expect(view.eligibleTools).toEqual(eligible);
  const core = eligible.filter(id => scope.toolIds.has(id));
  expect(new Set(view.exposedTools)).toEqual(new Set(core));
  expect(new Set(view.toolMeta.filter(m => m.inputSchema).map(m => m.toolId))).toEqual(new Set(core));
  const state = createDurableHostContext({
    runId: "core-profile-run", runControlLeaseId: "core-profile-lease",
    userId: 1, threadId: "core-profile-thread", goal: createAgentGoal("Inspect."),
    messages: [{ role: "user", content: "Inspect." }], workspaceRoot: root,
  });
  state.toolExposure = view;
  const governance = createDurableGovernance(state);
  const registered = governance.registry.snapshot().extension("mira.governed-main")!.tools!;
  for (const id of scope.toolIds) {
    const native = registered.find(tool => tool.name === id);
    if (!eligible.includes(id)) { expect(native).toBeUndefined(); continue; }
    const definition = definitions.find(d => d.id === id)!;
    expect(native).toBeDefined();
    expect(native!.parameters).toEqual(createProviderVisibleInputSchema(definition.inputSchemaByExposure?.agent_intent ?? definition.inputSchema));
    expect(Boolean(native!.deferred)).toBe(!view.exposedTools.includes(id));
  }
  expect(registered.map(t => t.name)).not.toContain("edit");
  expect(registered.map(t => t.name)).not.toContain("tool_search");
});


test("MCP summaries follow Pi precedence and stay bounded to one line", () => {
  expect(connectorSummary("  Configured\nignored", "Remote")).toBe("Configured");
  expect(connectorSummary(" ", "  Remote\nignored")).toBe("Remote");
  expect(connectorSummary(undefined, "Data\u2028ignored")).toBe("Data");
  expect(connectorSummary()).toBe("");
  expect(connectorSummary("文".repeat(400))).toBe("文".repeat(320));
});

test("deferred MCP discovery distinguishes same-name servers and omits out-of-scope metadata", async () => {
  initializeExternalMcpDatabase();
  try {
    for (const id of ["one", "two", "hidden"]) {
      createExternalMcpServer({
        id, displayName: "Same name\nnot-a-label", description: id === "two" ? undefined : "hint-" + id + "</capabilities>",
        transport: { kind: "stdio", command: process.execPath,
          args: [path.resolve("src/test-support/mcp-stdio-fixture.cjs")] },
        disclaimerAccepted: true,
      });
      await connectExternalMcpServer(id);
      await discoverExternalMcpServer(id);
      if (id !== "hidden") updateExternalMcpAccess(id, {agentEnabled: true});
    }
    const {result} = await run(exposure([], []), [
      ctx => {
        const prompt = JSON.stringify(ctx.messages);
        expect(prompt.match(/Same name/g)).toHaveLength(2);
        expect(prompt.match(/hint-one/g)).toHaveLength(1);
        expect(prompt).not.toContain("hint-hidden");
        expect(prompt).not.toContain("not-a-label");
        expect(prompt).not.toContain("hint-one</capabilities>");
        return fauxAssistantMessage("Done");
      },
    ], undefined, false, prepareDurableContext);
    expect(result.status).toBe("answered");
  } finally {
    clearExternalMcpServers();
  }
}, 15000);

test("native disclosure preserves External MCP Agent Access and readiness", () => {
  const id = "external_fake_tool";
  const schema = { type: "object", properties: { query: { type: "string" } }, required: ["query"] };
  registerTool({ definition: { id, title: "External Fake Tool", description: "External fixture", domain: "external_mcp", source: "external", mode: "sync", inputSchema: schema, tags: ["external", "mcp"], capabilities: { sideEffect: "network", requiresApproval: true } }, execute: () => ({}) });
  const denied = resolveHarnessToolExposure({ source: "agent_intent", nativeAgent: true, allowExternal: true, allowedExternalToolIds: [] });
  expect(denied.exposedToolIds).not.toContain(id);
  expect(projectDurableExposure(denied.exposedToolIds, [id]).toolMeta.some(tool => tool.toolId === id)).toBe(false);
  const allowed = resolveHarnessToolExposure({ source: "agent_intent", nativeAgent: true, allowExternal: true, allowedExternalToolIds: [id] });
  expect(allowed.exposedToolIds).toContain(id);
  const deferred = projectDurableExposure(allowed.exposedToolIds, []);
  expect(deferred.eligibleTools).toContain(id);
  expect(deferred.exposedTools).not.toContain(id);
  expect(deferred.toolMeta.find(tool => tool.toolId === id)).not.toHaveProperty("inputSchema");
  expect(projectDurableExposure(allowed.exposedToolIds, [id]).toolMeta.find(tool => tool.toolId === id)?.inputSchema).toEqual(schema);
  registerToolRuntimeReadiness(id, () => ({ state: "unavailable", reason: "Connector not ready" }));
  expect(projectDurableExposure(allowed.exposedToolIds, [id]).eligibleTools).not.toContain(id);
});

test("native admission offers the complete ready core and does not promote user-selected extensions", async () => {
  registerTool(globTool);
  registerTool(writeTool);
  registerTool(terminalTool);
  registerTool(webSearchTool);
  registerTool(webFetchTool);
  registerToolRuntimeReadiness("web_search", () => ({state:"unavailable",reason:"Search provider not configured"}));
  registerTool({
    definition: {...readTool.definition,id:"browser_attached_look",title:"Attached Browser Look",description:"Inspect attached browser fixture",domain:"browser_action"},
    execute: () => ({}),
  });
  const {result} = await run(exposure([],[]), [
    ctx => {
      const sections = Object.assign({}, ...ctx.messages.filter(m=>m.role==="system").map(m=>m.sections??{}));
      expect(sections.environment).toContain(`Workspace root: ${root}`);
      expect(sections.environment).toContain(`Platform: ${process.platform}`);
      expect(sections.environment).toContain('paths relative to the workspace root ("." for the root)');
      expect(sections.capabilities).toContain("User-selected tool group preferences for this turn: 触界");
      expect(sections.capabilities).toContain("Some explicitly selected tool groups are not available");
      expect(sections.capabilities).toContain("Workspace Lookup");
      expect(sections.capabilities).toContain("Web: Web Fetch");
      expect(sections.capabilities).not.toContain("Web Search");
      expect(sections.capabilities).toContain("tool_search");
      const offered=ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name);
      expect(offered).toEqual(expect.arrayContaining(["read","list","glob","write","edit","terminal","web_fetch","tool_search"]));
      expect(offered).not.toContain("browser_attached_look");
      expect(offered).not.toContain("web_search");
      return turn(call("read-core","read",{path:"note.txt"}),call("discover-extension","tool_search",{query:"browser_attached_look",limit:1}));
    },
    ctx => {
      const offered=ctx.messages.flatMap(m=>m.role==="system"?m.toolsAdded??[]:[]).map(t=>t.name);
      expect(offered).toContain("browser_attached_look");
      expect(offered).not.toContain("web_search");
      return fauxAssistantMessage("Core read and extension discovery available.");
    },
  ],input=>({...input,requestedToolGroupIds:["browser_attached","missing-package"]}),false,async state=>{
    for(const field of ["currentTaskFrame","nextAction","iterationCount","maxIterations","progressiveResolution","finalizationPacket","pendingToolCall","policyDecision","checkpoint"])expect(state).not.toHaveProperty(field);
    const prepared=await prepareDurableContext(state);
    expect(prepared).not.toHaveProperty("progressiveResolution");
    expect(prepared).not.toHaveProperty("toolIntent");
    expect(prepared.toolExposure?.eligibleTools).not.toContain("web_search");
    expect(prepared.toolExposure?.exposedTools).not.toContain("browser_attached_look");
    return prepared;
  });
  expect(result.status).toBe("answered");
  expect(result.accounting.committedResponses).toBe(2);
  expect(toolResults(result).find(m=>m.toolName==="tool_search")?.details).toMatchObject({loaded:["browser_attached_look"]});
},20000);


test.each([false, true])("length settlement is incomplete and never executes truncated tool arguments (partial text=%s)", async partialText => {
  const { result, frames } = await run(exposure(["edit","read"],["edit","read"]), [
    fauxAssistantMessage([...(partialText ? [{type:"text" as const,text:"Partial answer"}] : []), call("truncated", "edit", {})], {stopReason:"length"}),
  ]);
  expect(result.status).toBe("unanswered");
  expect(result.reason).toBe("output_limit");
  expect(result.accounting.committedResponses).toBe(1);
  expect(result.answer).toBe(partialText ? "Partial answer" : "");
  expect(toolResults(result)).toHaveLength(0);
  expect(fs.readFileSync(path.join(root,"note.txt"),"utf8")).toBe(marker);
  const terminal = frames.find(f=>f.kind==="terminal");
  expect(terminal).toMatchObject({kind:"terminal",item:{status:"unanswered",reason:"output_limit",effectsUncertain:false}});
  expect(parseDurablePublicFrame(terminal)).toEqual(terminal);
}, 20000);


test("native model sees tool output without evidence envelopes; details retain execution identity",async()=>{
  const returned={files:[{path:"note.txt",size:marker.length},{path:"other.txt",size:0}],nextCursor:null};
  registerTool({...readTool,execute:()=>({structuredContent:returned})});
  const {result,frames}=await run(exposure(["read"],["read"]),[
    turn(call("direct-result","read",{path:"note.txt"})),
    ctx=>{const r=ctx.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="direct-result");expect(r?.role).toBe("toolResult");if(r?.role!=="toolResult")throw Error("Missing receipt");expect(r.content).toHaveLength(1);const block=r.content[0];expect(block.type).toBe("text");if(block.type!=="text")throw Error("Missing text");expect(JSON.parse(block.text)).toEqual(returned);return fauxAssistantMessage("Found two files.");}
  ]);
  expect(result.status).toBe("answered");
  expect(toolResults(result)[0].details).toMatchObject({nativeCallId:"direct-result",toolId:"read",status:"completed",invocationId:expect.any(String)});
  const details=toolResults(result)[0].details as {invocationId:string};
  expect(getHarnessInvocation(details.invocationId)?.result).toEqual(returned);
  expect(frames.flatMap(f=>f.kind==="commit"?f.operations:[]).flatMap(op=>op.op==="upsert"?[op.item]:[])).toEqual(expect.arrayContaining([expect.objectContaining({kind:"tool",toolId:"read",status:"completed"})]));
},20000);

test("explicit tool error survives completed Harness invocation and public projection",async()=>{
  const original=readTool.execute;
  registerTool({...readTool,execute:context=>context.args.path==="failed.txt"?{structuredContent:{ok:false,error:{code:"fixture_read_failure",message:"Fixture tool could not read the resource."},optional:undefined},isError:true}:original(context)});
  const {result,frames}=await run(exposure(["read"],["read"]),[
    turn(call("failed-read","read",{path:"failed.txt"})),
    ctx=>{const result=ctx.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="failed-read");expect(JSON.stringify(result?.content)).toContain("Fixture tool could not read the resource.");expect(JSON.stringify(result?.content)).toContain("fixture_read_failure");expect(JSON.stringify(result?.content)).not.toContain("serialization failed");return turn(call("valid-read","read",{path:"note.txt"}));},
    fauxAssistantMessage("Read the second resource.")
  ]);
  expect(result.status).toBe("answered");
  expect(toolResults(result).map(m=>m.isError)).toEqual([true,false]);
  expect(toolResults(result).map(m=>(m.details as {status?:string}|undefined)?.status)).toEqual(["failed","completed"]);
  expect(toolResults(result)[0].details).toMatchObject({status:"failed"});
  const activities=frames.flatMap(f=>f.kind==="commit"?f.operations:[]).flatMap(op=>op.op==="upsert"?[op.item]:[]);
  expect(activities).toEqual(expect.arrayContaining([expect.objectContaining({kind:"tool",toolId:"read",status:"failed"}),expect.objectContaining({kind:"tool",toolId:"read",status:"completed"})]));
},20000);

test("native presentation section teaches explicit workspace links without a delivery tool", async () => {
  const {result} = await run(exposure(["read"],["read"]), [
    ctx => {
      const sections = Object.assign({}, ...ctx.messages.filter(m=>m.role==="system").map(m=>m.sections??{}));
      expect(sections.presentation).toContain("[pelican.svg](#mira-workspace/pelican.svg)");
      expect(sections.presentation).toContain("workspace-relative");
      return fauxAssistantMessage("[note.txt](#mira-workspace/note.txt)");
    },
  ]);
  expect(result.status).toBe("answered");
  expect(result.answer).toContain("[note.txt](#mira-workspace/note.txt)");
});

test("local Pi discovers Atlas, retrieves once, follows the source and emits only version locators", async () => {
  vi.stubEnv("SETTINGS_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
  const user = getSqlite().prepare("SELECT id,username,role FROM users WHERE id=1").get() as {id:number;username:string;role:"admin"};
  const token = createLocalLoginAccessToken(user);
  const profile = verifyLocalBrowserProfileToken(token)!;
  const host = new AtlasHost(atlasDatabasePath(root), () => {});
  const settings = new AtlasModelSettings(host);
  const service = createAtlasBuiltin(host, settings);
  const fetchMock = vi.fn(async () => Response.json({success:true,result:{data:[[1,0,0,0]]}}));
  vi.stubGlobal("fetch", fetchMock);
  try {
    host.start();
    await settings.restore();
    await service.start();
    await host.mutate(r => {
      r.manager.createCollection({id:"c",name:"Test"});
      r.manager.importDocument({id:"d",collectionId:"c",title:"Test",content:marker,mediaType:"text/plain"});
    });
    await settings.save({provider:"cloudflare",endpoint:"a".repeat(32),credential:"synthetic",model:"@cf/baai/bge-m3",dimensions:4,allowCloudTextEgress:true});
    await host.idle();
    await settings.testConnection();
    expect((await service.update(profile,true)).state).toBe("ready");
    agentExecutionSettingsRepository.setApproval(1,"high");
    const search = externalMcpModelName("mcp:builtin~atlas:tool:atlas_search");
    const read = externalMcpModelName("mcp:builtin~atlas:tool:atlas_read");
    fetchMock.mockClear();
    const {result,frames} = await run(exposure([],[]), [
      ctx => {
        expect(JSON.stringify(ctx.messages)).toContain("read versioned sources");
        expect(JSON.stringify(ctx.messages)).not.toContain(marker);
        return turn(call("discover","tool_search",{query:"atlas_search atlas_read"}));
      },
      turn(call("find",search,{query:"MIRA"})),
      ctx => {
        expect(JSON.stringify(ctx.messages).split(marker)).toHaveLength(2);
        return turn(call("follow",read,{document_id:"d",document_version:1}));
      },
      fauxAssistantMessage("Done"),
    ], undefined, false, prepareDurableContext, token);
    const records = toolResults(result);
    expect(records.map(m=>[m.toolName,m.isError])).toEqual([["tool_search",false],[search,false],[read,false]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(frames)).not.toContain(marker);
    expect(JSON.stringify(frames)).toContain('"sources":[{"documentId":"d"');
    expect(frames.every(f=>!!parseDurablePublicFrame(f))).toBe(true);
    const plain = await run(exposure([],[]),[fauxAssistantMessage("Hello")],undefined,false,prepareDurableContext,token);
    expect(toolResults(plain.result)).toHaveLength(0);
    const revoked = await run(exposure([],[]), [
      turn(call("discover", "tool_search", {query:"atlas_search"})),
      async () => {
        await service.update(profile, false);
        await service.update(profile, true);
        return turn(call("old", search, {query:"different query"}));
      },
      fauxAssistantMessage("Access expired"),
    ], undefined, false, prepareDurableContext, token);
    const rejected = toolResults(revoked.result);
    expect(rejected[0].details).toMatchObject({loaded: expect.arrayContaining([search])});
    expect(rejected[1]).toMatchObject({toolName:search, isError:true});
    const remote = await run(exposure([],[]), [
      ctx => {
        expect(JSON.stringify(ctx.messages)).not.toContain("Atlas");
        return fauxAssistantMessage("Hello");
      },
    ], undefined, false, prepareDurableContext);
    expect(remote.result.status).toBe("answered");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    await service.stop();
    await settings.close();
    await host.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}, 20000);

// Requires the document runtime, never a real provider.
test.runIf(process.env.WENSHU_PYTHON)("local Pi discovers WenShu and delivers four documents under the active workspace", async () => {
  vi.stubEnv("JWT_SECRET", randomBytes(32).toString("hex"));
  const user = getSqlite().prepare("SELECT id,username,role FROM users WHERE id=1").get() as {id:number;username:string;role:"admin"};
  const token = createLocalLoginAccessToken(user);
  const profile = verifyLocalBrowserProfileToken(token)!;
  registerTool(writeTool);
  const service = createWenshuBuiltin(root);
  const tasks = [
    ["docx_create",{output:"report.docx",title:"Northwind",sections:[{heading:"Sales",body:"120"}]}],
    ["xlsx_create",{output:"sales.xlsx",sheets:{Sales:[[120,80,"=A1-B1"]]}}],
    ["pptx_create",{output:"intro.pptx",title:"Northwind",slides:[{heading:"Sales",body:"120"}]}],
    ["pdf_create",{output:"summary.pdf",title:"Northwind",paragraphs:["Sales 120"]}],
  ] as const;
  const invoke = (name:string,args:Record<string,unknown>) => run(exposure([],[]),[
    turn(call("discover","tool_search",{query:name})),
    turn(call("create",externalMcpModelName("mcp:builtin~wenshu:tool:"+name),args)),
    fauxAssistantMessage("[" + args.output + "](#mira-workspace/" + args.output + ")"),
  ], undefined, false, prepareDurableContext, token);
  try {
    await service.start();
    expect(service.view(profile)).toEqual({state:"ready",agentEnabled:false});
    expect((await service.update(profile,true)).state).toBe("ready");
    const uri = "skill://wenshu-xlsx/SKILL.md";
    const marker = "Independently reconcile one period and any requested totals.";
    const guide = "mcp:builtin~wenshu:tool:wenshu_guide";
    // A package may already be bound while the current agent has a narrower live view.
    for (const visible of [["read"], [guide]]) {
      const limited = await run(projectDurableExposure(["read", guide], ["read"], visible), [
        ctx => {
          expect(JSON.stringify(ctx.messages)).not.toContain(uri);
          return fauxAssistantMessage("Limited");
        },
      ], undefined, false, undefined, token, undefined, true);
      expect(limited.result.status).toBe("answered");
    }
    const inspect = await run(exposure([],[]), [
      ctx => {
        expect(JSON.stringify(ctx.messages).match(/Local Python and Node.js SDKs/g)).toHaveLength(1);
        const prompt = JSON.stringify(ctx.messages);
        for (const format of ["docx", "xlsx", "pptx", "pdf"]) {
          expect(prompt).toContain("skill://wenshu-" + format + "/SKILL.md");
        }
        expect(prompt).toContain("Build or audit Excel models");
        expect(prompt).not.toContain(marker);
        expect(prompt).not.toContain("warnIfSlideHasOverlaps");
        const offered = ctx.messages.flatMap(m => m.role === "system" ? m.toolsAdded ?? [] : []);
        expect(offered.some(t => t.name.startsWith("mcp__builtin_wenshu__"))).toBe(false);
        return turn(call("discover", "tool_search", {query:"xlsx_create"}));
      },
      ctx => {
        expect(JSON.stringify(ctx.messages).split(uri)).toHaveLength(2);
        return turn(call("repeat", "tool_search", {query:"xlsx_create"}));
      },
      ctx => {
        const prompt = JSON.stringify(ctx.messages);
        expect(prompt.split(uri)).toHaveLength(2);
        expect(prompt).not.toContain(marker);
        const offered = ctx.messages.flatMap(m => m.role === "system" ? m.toolsAdded ?? [] : []);
        expect(offered.map(t => t.name)).toContain(externalMcpModelName("mcp:builtin~wenshu:tool:xlsx_create"));
        return turn(call("guide", "read", {path:uri}));
      },
      fauxAssistantMessage("Read"),
    ], undefined, false, prepareDurableContext, token, undefined, true);
    expect(JSON.stringify(toolResults(inspect.result).at(-1))).toContain(marker);
    const explicit = await run(exposure([], []), [
      ctx => {
        const prompt = JSON.stringify(ctx.messages);
        expect(prompt.split(marker)).toHaveLength(2);
        expect(prompt.split(uri)).toHaveLength(2);
        expect(prompt).toContain("skill://wenshu-docx/SKILL.md");
        return fauxAssistantMessage("Ready");
      },
    ], input => ({...input, messages:[{role:"user", content:"$wenshu-xlsx"}]}),
    false, prepareDurableContext, token, undefined, true);
    expect(explicit.result.status).toBe("answered");
    expect(toolResults(explicit.result)).toHaveLength(0);
    const group = withWorkbenchMetadata(listToolDefinitions())
      .find(tool => tool.id === "mcp:builtin~wenshu:tool:wenshu_guide")!.workbench!.groupId;
    const selected = await run(exposure([],[]), [
      ctx => {
        expect(JSON.stringify(ctx.messages)).toContain(uri);
        expect(JSON.stringify(ctx.messages)).not.toContain(marker);
        return fauxAssistantMessage("Available");
      },
    ], input => ({...input, requestedToolGroupIds:[group]}), false, prepareDurableContext, token, undefined, true);
    expect(selected.result.status).toBe("answered");
    const denied = await invoke("docx_create",tasks[0][1]);
    expect(toolResults(denied.result)[1]).toMatchObject({isError:true,details:{status:"blocked"}});
    expect(fs.existsSync(path.join(root,"report.docx"))).toBe(false);
    agentExecutionSettingsRepository.setApproval(1,"high");
    for(const [name,args] of tasks) {
      const {result}=await invoke(name,args);
      const records=toolResults(result);
      expect(records[1], JSON.stringify(records).slice(-1200)).toMatchObject({isError:false});
      expect(fs.statSync(path.join(root,args.output)).size).toBeGreaterThan(100);
      expect(JSON.stringify(records[1])).toContain(args.output);
      expect(result.answer).toContain("#mira-workspace/"+args.output);
    }
    const delegated = await run(exposure([],[]),[
      turn(call("parent","delegate_task",{goal:"Write child.pdf",acceptanceCriteria:["Report file"]})),
      fauxAssistantMessage("[child.pdf](#mira-workspace/child.pdf)"),
    ],undefined,false,prepareDurableContext,token,[
      ctx => {
        expect(JSON.stringify(ctx.messages)).toContain("skill://wenshu-pdf/SKILL.md");
        expect(JSON.stringify(ctx.messages)).not.toContain(marker);
        return turn(call("search","tool_search",{query:"pdf_create"}));
      },
      ctx => {
        expect(JSON.stringify(ctx.messages)).toContain("skill://wenshu-pdf/");
        return turn(call("write",externalMcpModelName("mcp:builtin~wenshu:tool:pdf_create"),{...tasks[3][1],output:"child.pdf"}));
      },
      fauxAssistantMessage("Saved child.pdf"),
    ], true);
    expect(toolResults(delegated.result)[0].details).toMatchObject({status:"returned"});
    expect(fs.readFileSync(path.join(root,"child.pdf")).subarray(0,4).toString()).toBe("%PDF");
    const collision=await invoke("docx_create",tasks[0][1]);
    expect(toolResults(collision.result)[1].isError).toBe(true);
    expect(service.view(profile).state).toBe("ready");
    const resource = "skill://wenshu-pptx/assets/layout.js";
    const copy = await run(exposure([], []), [
      turn(call("copy", "write", {path:"layout.cjs", skillUri:resource})),
      async () => {
        await service.update(profile, false);
        await service.update(profile, true);
        return turn(call("revoked", "write", {path:"revoked.cjs", skillUri:resource}));
      },
      ctx => {
        // Earlier messages can retain the initial catalog. Revocation must not publish it again.
        expect(JSON.stringify(ctx.messages).split(uri).length).toBeLessThanOrEqual(2);
        return fauxAssistantMessage("Done");
      },
    ], undefined, false, prepareDurableContext, token, undefined, true);
    expect(copy.result.status).toBe("answered");
    expect(toolResults(copy.result)).toMatchObject([
      {toolName:"write", isError:false}, {toolName:"write", isError:true},
    ]);
    expect(fs.readFileSync(path.join(root, "layout.cjs"), "utf8")).toContain("warnIfSlideHasOverlaps");
    expect(fs.existsSync(path.join(root, "revoked.cjs"))).toBe(false);
    await service.update(profile, false);
    const off = await run(exposure([],[]), [
      ctx => {
        expect(JSON.stringify(ctx.messages)).not.toContain(uri);
        return turn(call("not-available", "read", {path:uri}));
      },
      fauxAssistantMessage("Unavailable"),
    ], input => ({...input, requestedToolGroupIds:[group]}), false, prepareDurableContext, token, undefined, true);
    expect(toolResults(off.result)[0].isError).toBe(true);
  } finally { await service.stop(); }
}, 60000);
