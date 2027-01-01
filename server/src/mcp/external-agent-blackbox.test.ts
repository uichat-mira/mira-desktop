import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import sharp from "sharp";
import { executeHarnessInvocation, getHarnessInvocationModelContent } from "@/harness/invocations";
import { clearHarnessRegistry } from "@/harness/registry";
import {
  clearExternalMcpServers,
  connectExternalMcpServer,
  createExternalMcpServer,
  discoverExternalMcpServer,
  getExternalMcpServer,
  initializeExternalMcpDatabase,
  registerAllExternalMcpCapabilities,
  resolveAgentEligibleExternalMcpCapabilities,
  updateExternalMcpServerConfig,
  updateExternalMcpAccess,
} from "./external.js";

const dbPath = `.test-artifact/external-agent-blackbox-${crypto.randomUUID()}.sqlite`;

type RemoteMode = "success" | "rpc-error" | "empty-result" | "stale-once" | "stale-always" | "timeout";

const jsonResponse = (body: unknown, headers: Record<string, string> = {}) => ({
  statusCode: 200,
  headers: {
    "content-type": "application/json",
    "mcp-session-id": "remote-session",
    ...headers,
  },
  body: JSON.stringify(body),
});

const startRemoteMcp = async (mode: RemoteMode, imageData?:string, annotations?:unknown, replyText = "healthy token=secret-value") => {
  let toolsCallCount = 0;
  let initializeCount = 0;
  let listCount = 0;
  let currentMode = mode;
  const server = http.createServer(async (request, response) => {
    let body = "";
    request.setEncoding("utf8");
    for await (const chunk of request) body += chunk;
    const message = body ? (JSON.parse(body) as {method?:string;id?:number|string}) : {method:undefined,id:undefined};
    if(request.method==="DELETE"){response.writeHead(204);response.end();return;}
    let result: { statusCode: number; headers: Record<string, string>; body: string };

    if (message.method === "initialize") {
      initializeCount += 1;
      result = jsonResponse({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2025-06-18",
          serverInfo: { name: "blackbox", version: "1.0.0" },
          instructions: "Read health. token=private-value\nNEVER_DISCLOSE_SECOND_LINE",
          capabilities: { tools: {} },
        },
      });
    } else if (message.method === "notifications/initialized") {
      response.writeHead(202);
      response.end();
      return;
    } else if (message.method === "tools/list") {
      listCount += 1;
      result = jsonResponse({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          tools: listCount > 1 && currentMode === "empty-result"
            ? []
            : [{
                name: "health_check",
                title: "Health Check",
                description: "Read-only health check",
                ...(annotations === undefined ? {} : {annotations}),
                inputSchema: { type: "object", additionalProperties: false },
              }],
        },
      });
    } else if (message.method === "tools/call") {
      toolsCallCount += 1;
      if (currentMode === "timeout") {
        await new Promise((resolve) => setTimeout(resolve, 100));
        result = jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: { content: [{ type: "text", text: "late response" }] },
        });
      } else if (currentMode === "stale-once" && toolsCallCount === 1 || currentMode === "stale-always") {
        result = { statusCode: 404, headers: {}, body: "stale session" };
      } else if (currentMode === "rpc-error") {
        result = jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: "remote tool failed token=secret-value" },
        });
      } else if (currentMode === "empty-result") {
        result = jsonResponse({ jsonrpc: "2.0", id: message.id });
      } else {
        result = jsonResponse({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            content: imageData?[{type:"image",mimeType:"image/png",data:imageData}]:[{ type: "text", text: replyText }],
            secret: "secret-value",
          },
        });
      }
    } else {
      result = jsonResponse({ jsonrpc: "2.0", id: message.id, result: {} });
    }

    response.writeHead(result.statusCode, result.headers);
    response.end(result.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    stats: () => ({ toolsCallCount, initializeCount, listCount }),
    setMode: (next: RemoteMode) => { currentMode = next; },
  };
};

async function approvalThread() {
  const { initializeAuthDatabase } = await import("@/db/auth.db");
  const { initializeModelConfigDatabase } = await import("@/db/model-config.db");
  const { initializeKnowledgeBaseDatabase } = await import("@/db/knowledge-base.db");
  const { initializeRoleDatabase } = await import("@/db/role.db");
  const { initializeThreadDatabase } = await import("@/db/thread.db");
  const { threadService } = await import("@/services/thread.service");
  initializeAuthDatabase(); initializeModelConfigDatabase(); initializeKnowledgeBaseDatabase(); initializeRoleDatabase(); initializeThreadDatabase();
  return threadService.createThread({userId:1,title:"External approval scope",toolApprovalThreshold:"high"});
}

describe("external MCP Agent blackbox", () => {
  beforeEach(() => {
    fs.mkdirSync(path.dirname(dbPath),{recursive:true});
    process.env.DATABASE_URL = `file:${dbPath}`;
    initializeExternalMcpDatabase();
    clearExternalMcpServers();
    clearHarnessRegistry();
  });

  afterEach(() => {
    clearExternalMcpServers();
    clearHarnessRegistry();
    delete process.env.DATABASE_URL;
  });

  test("runs record -> connect -> discover -> Agent Access -> approval -> tools/call exactly once", async () => {
    const remote = await startRemoteMcp("success");
    try {
      const created = createExternalMcpServer({
        id: "blackbox-http",
        displayName: "Blackbox HTTP",
        transport: { kind: "streamable-http", url: remote.url },
        disclaimerAccepted: true,
      });
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();

      const toolId = "mcp:blackbox-http:tool:health_check";
      assert.deepEqual(resolveAgentEligibleExternalMcpCapabilities()[0]?.connector, {
        id: created.id, name: "Blackbox HTTP", summary: "Read health. token=[REDACTED]",
      });
      assert.deepEqual(resolveAgentEligibleExternalMcpCapabilities().map((tool) => tool.id), [toolId]);
      const args = {};
      const first = await executeHarnessInvocation({ toolId, args });
      assert.equal(first.status, "awaiting_approval");
      assert.equal(remote.stats().toolsCallCount, 0);

      const second = await executeHarnessInvocation({
        toolId,
        args,
        approvedInvocations: [{ toolId, inputHash: createInvocationInputHash(args) }],
      });
      assert.equal(second.status, "completed");
      assert.equal(remote.stats().toolsCallCount, 1);
      assert.equal(JSON.stringify(second).includes("secret-value"), false);
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test.each([
    ["Harness", "X", 25_000, undefined],
    ["Pi bytes", "字", 19_000, undefined],
    ["model budget", "Q", 5_000, 100],
  ] as const)("reports completed, without repeating a tool call or returning partial JSON at the %s limit", async (_case, unit, count, room) => {
    const { freezeNativeCall, invokeFrozenNativeCall } = await import("@/agent/durable-runtime/invocation");
    const { createAgentGoal } = await import("@/agent/run-goal");
    const thread = await approvalThread();
    const body = JSON.stringify({ items: [unit.repeat(count), "end-of-reply"] });
    const remote = await startRemoteMcp("success", undefined, { readOnlyHint: false }, body);
    try {
      const created = createExternalMcpServer({
        id: "large-http", displayName: "Large fixture", disclaimerAccepted: true,
        transport: { kind: "streamable-http", url: remote.url },
      });
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();
      const call = freezeNativeCall("mcp:large-http:tool:health_check", {});
      const result = await invokeFrozenNativeCall({
        userId: 1, threadId: thread.id, runId: crypto.randomUUID(), goal: createAgentGoal("Synthetic JSON"),
        messages: [], toolResultRoom: () => room,
      }, call, true);
      assert.equal(result.status, "completed");
      assert.equal(remote.stats().toolsCallCount, 1);
      assert.ok(result.text.length < 300, "oversized partial payload must not be delivered");
      const receipt = JSON.parse(result.text);
      assert.equal(receipt.status, "completed");
      assert.equal(receipt.truncated, true);
      assert.match(receipt.notice, /do not repeat/i);
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test("actual HTTP MCP annotations survive discovery and registration; absent and invalid stay unknown",async()=>{
    const { assessToolRisk } = await import("@ui-chat-mira/core/tool-risk");
    const thread = await approvalThread();

    for (const [annotations, risk] of [
      [{readOnlyHint:true}, "low"],
      [{readOnlyHint:false, destructiveHint:false, openWorldHint:false}, "medium"],
      [{readOnlyHint:false, destructiveHint:true}, "high"],
      [{readOnlyHint:true, openWorldHint:"false"}, "unknown"],
      [undefined, "unknown"],
    ] as const) {
      const remote=await startRemoteMcp("success",undefined,annotations);
      try {
        const created=createExternalMcpServer({id:"risk-http",displayName:"Risk HTTP",transport:{kind:"streamable-http",url:remote.url},disclaimerAccepted:true});
        await connectExternalMcpServer(created.id);
        await discoverExternalMcpServer(created.id);
        updateExternalMcpAccess(created.id,{agentEnabled:true});
        registerAllExternalMcpCapabilities();
        const tool=resolveAgentEligibleExternalMcpCapabilities().find(t=>t.id==="mcp:risk-http:tool:health_check");
        assert.ok(tool);
        assert.equal(assessToolRisk(tool.mcpAnnotations),risk);
        const unscoped=await executeHarnessInvocation({toolId:tool.id,args:{},userId:1,threadId:thread.id});
        assert.equal(unscoped.status,"awaiting_approval");
        assert.equal(remote.stats().toolsCallCount,0);
        const scoped=await executeHarnessInvocation({toolId:tool.id,args:{},userId:1,threadId:thread.id,agentThreadId:thread.id});
        assert.equal(scoped.status,risk==="unknown"?"awaiting_approval":"completed");
        assert.equal(remote.stats().toolsCallCount,risk==="unknown"?0:1);

      } finally { clearExternalMcpServers(); await remote.close(); }
    }
  });

  test("actual HTTP MCP image remains in private Harness model content, not structured records",async()=>{
    const data=(await sharp({create:{width:64,height:64,channels:3,background:"green"}}).png().toBuffer()).toString("base64");
    const remote=await startRemoteMcp("success",data);
    try{
      const created=createExternalMcpServer({id:"image-http",displayName:"Image HTTP",transport:{kind:"streamable-http",url:remote.url},disclaimerAccepted:true});
      await connectExternalMcpServer(created.id);await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id,{agentEnabled:true});
      const toolId="mcp:image-http:tool:health_check";
      const result=await executeHarnessInvocation({toolId,args:{},approvedInvocations:[{toolId,inputHash:createInvocationInputHash({})}]});
      assert.equal(result.status,"completed");
      assert.equal(remote.stats().toolsCallCount,1);
      assert.equal(JSON.stringify(result).includes(data),false);
      assert.deepEqual(getHarnessInvocationModelContent(result.id)?.blocks,[{type:"image",mimeType:"image/png",data}]);
    }finally{clearExternalMcpServers();await remote.close();}
  });
  test.each([
    ["stale-once", 1, "failed"],
    ["stale-always", 1, "failed"],
    ["rpc-error", 1, "failed"],
    ["empty-result", 1, "failed"],
  ] as const)("keeps %s bounded with %d tools/call attempt(s)", async (mode, expectedCalls, expectedStatus) => {
    const remote = await startRemoteMcp(mode);
    try {
      const created = createExternalMcpServer({
        id: `blackbox-${mode}`,
        displayName: `Blackbox ${mode}`,
        transport: { kind: "streamable-http", url: remote.url },
        disclaimerAccepted: true,
      });
      updateExternalMcpServerConfig(created.id,{endpointUrl:remote.url,timeoutMs:500,authType:"none",customHeadersJson:"{}"});
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();
      const toolId = `mcp:blackbox-${mode}:tool:health_check`;
      const invocation = await executeHarnessInvocation({
        toolId,
        args: {},
        approvedInvocations: [{ toolId, inputHash: createInvocationInputHash({}) }],
      });
      assert.equal(invocation.status, expectedStatus);
      assert.equal(remote.stats().toolsCallCount, expectedCalls);
      if (mode === "stale-always") {
        assert.match(invocation.error?.message ?? "", /outcome uncertain/i);
      }
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test("returns a bounded timeout failure without retrying a healthy request", async () => {
    const remote = await startRemoteMcp("timeout");
    try {
      const created = createExternalMcpServer({
        id: "blackbox-timeout",
        displayName: "Blackbox timeout",
        transport: { kind: "streamable-http", url: remote.url },
        disclaimerAccepted: true,
      });
      updateExternalMcpServerConfig(created.id, {
        endpointUrl: remote.url,
        timeoutMs: 20,
        authType: "none",
        customHeadersJson: "{}",
        envJson: "{}",
      });
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();
      const invocation = await executeHarnessInvocation({
        toolId: "mcp:blackbox-timeout:tool:health_check",
        args: {},
        approvedInvocations: [{
          toolId: "mcp:blackbox-timeout:tool:health_check",
          inputHash: createInvocationInputHash({}),
        }],
      });
      assert.equal(invocation.status, "failed");
      assert.equal(remote.stats().toolsCallCount, 1);
      assert.match(invocation.error?.message ?? "", /timed out|timeout/i);
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test("revoked Agent Access blocks an old approved call before remote execution", async () => {
    const remote = await startRemoteMcp("success");
    try {
      const created = createExternalMcpServer({
        id: "blackbox-revoked",
        displayName: "Blackbox Revoked",
        transport: { kind: "streamable-http", url: remote.url },
        disclaimerAccepted: true,
      });
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();
      const toolId = "mcp:blackbox-revoked:tool:health_check";
      updateExternalMcpAccess(created.id, { agentEnabled: false });
      const invocation = await executeHarnessInvocation({
        toolId,
        args: {},
        approvedInvocations: [{ toolId, inputHash: createInvocationInputHash({}) }],
      });
      assert.equal(invocation.status, "failed");
      assert.equal(remote.stats().toolsCallCount, 0);
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test("rediscover removes an old projected tool before an old approved call", async () => {
    const remote = await startRemoteMcp("success");
    try {
      const created = createExternalMcpServer({
        id: "blackbox-rediscover",
        displayName: "Blackbox Rediscover",
        transport: { kind: "streamable-http", url: remote.url },
        disclaimerAccepted: true,
      });
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id, { agentEnabled: true });
      registerAllExternalMcpCapabilities();
      remote.setMode("empty-result");
      await discoverExternalMcpServer(created.id);
      assert.equal(getExternalMcpServer(created.id).discoveredTools.length, 0);
      const toolId = "mcp:blackbox-rediscover:tool:health_check";
      await assert.rejects(() => executeHarnessInvocation({
        toolId,
        args: {},
        approvedInvocations: [{ toolId, inputHash: createInvocationInputHash({}) }],
      }), /Tool not found/);
      assert.equal(remote.stats().toolsCallCount, 0);
    } finally {
      clearExternalMcpServers();
      await remote.close();
    }
  });

  test("does not restart and replay stdio after the server records an effect then exits", async () => {
    const marker=path.resolve(".test-artifact","stdio-effect-"+crypto.randomUUID()+".marker");
    try {
      const created=createExternalMcpServer({id:"blackbox-stdio",displayName:"Blackbox stdio",
        transport:{kind:"stdio",command:process.execPath,args:[path.resolve("src/test-support/mcp-stdio-fixture.cjs"),"exit",marker]},
        disclaimerAccepted:true});
      await connectExternalMcpServer(created.id);
      await discoverExternalMcpServer(created.id);
      updateExternalMcpAccess(created.id,{agentEnabled:true});
      const toolId="mcp:blackbox-stdio:tool:health_check";
      const result=await executeHarnessInvocation({toolId,args:{},approvedInvocations:[{toolId,inputHash:createInvocationInputHash({})}]});
      assert.equal(result.status,"failed");
      assert.equal(result.error?.code,"external_mcp_outcome_uncertain");
      assert.equal(result.error?.retryable,false);
      assert.equal(fs.readFileSync(marker,"utf8"),"call\n");
    }finally{fs.rmSync(marker,{force:true});}
  });

});
