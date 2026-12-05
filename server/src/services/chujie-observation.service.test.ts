import { EventEmitter } from "node:events";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { ToolInvocationContext } from "@/mcp/core/definitions.js";
import { withLocalChujieAuthority, resolveChujieReadiness, observeChujie } from "./chujie-observation.service.js";
import { evaluateAgentToolPolicy } from "@/agent/policy.js";
import { chujieLookTool } from "@/mcp/tools/chujie-look.tool.js";
import { registerTool, clearHarnessRegistry } from "@/harness/registry.js";
import { executeHarnessInvocation, getHarnessInvocationModelContent, clearHarnessInvocations } from "@/harness/invocations.js";
import { resolveHarnessToolExposure } from "@/harness/exposure.js";

vi.mock("@/db/auth.db.js", () => ({
  verifyAccessToken: (token: string) => token === "local-test-token" ? {id:7} : null,
  verifyLocalBrowserProfileToken: (token: string) => token === "local-test-token" ? "10000000-0000-4000-8000-000000000001" : null,
}));
vi.mock("@/db/repositories/thread.repository.js", () => ({
  threadRepository: { findById: (threadId: string, userId: number) => threadId === "thread-a" && userId === 7 ? { id: threadId } : null },
}));
const scope = {token:"local-test-token",userId:7,threadId:"thread-a"};
const context = (userId = 7, threadId = "thread-a") => ({userId,threadId,signal:new AbortController().signal} as ToolInvocationContext);
afterEach(() => {
  clearHarnessRegistry(); clearHarnessInvocations();
  vi.restoreAllMocks();
});
function transport(tabs = [{id:"target",status:"live"}]) {
  const channel = Object.assign(new EventEmitter(), { connected: true });
  const send = vi.fn((m: any, callback?: (error: null) => void) => {
    callback?.(null);
    if (m.type === "request") queueMicrotask(() => channel.emit("message", {
      channel:m.channel,type:"result",requestId:m.requestId,ok:true,
      result:m.mode === "tabs" ? {tabs} : m.mode === "screenshot"
        ? {title:"fixture",screenshot:{mimeType:"image/jpeg",data:"YWJj",width:1,height:1,cropped:false}}
        : {title:"fixture",text:"observed fixture"},
    }, undefined));
    return true;
  });
  return Object.assign(channel, { send });
}
describe("local Chujie authority and Harness", () => {
  it("uses the existing read-only Agent policy without changing browser interaction approval", () => {
    expect(evaluateAgentToolPolicy(chujieLookTool.definition).type).toBe("allow");
    expect(evaluateAgentToolPolicy({...chujieLookTool.definition,domain:"browser_action"}).type).toBe("require_approval");
  });
  it("fails closed for standalone/remote/invalid token/no targets; denies foreign scope", async () => {
    expect(resolveChujieReadiness().state).toBe("unavailable");
    await expect(observeChujie(context(),"page")).rejects.toThrow("authorized");
    const channel = transport();
    await withLocalChujieAuthority({...scope,token:undefined}, async () => {
      expect(resolveChujieReadiness().state).toBe("unavailable");
    }, channel);
    expect(channel.send).not.toHaveBeenCalled();
    await withLocalChujieAuthority({...scope,token:"remote"}, async () => {
      expect(resolveChujieReadiness().state).toBe("unavailable");
    }, channel);
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveChujieReadiness().state).toBe("ready");
      await expect(observeChujie(context(8),"page")).rejects.toThrow("authorized");
      await expect(observeChujie(context(7,"thread-b"),"page")).rejects.toThrow("authorized");
      expect(await observeChujie(context(),"snapshot")).toMatchObject({text:"observed fixture"});
    }, channel);
    expect(resolveChujieReadiness().state).toBe("unavailable");
    const empty = transport([]);
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveChujieReadiness().state).toBe("unavailable");
    }, empty);
  });
  it("discloses and executes through Harness, with images confined to model content", async () => {
    const channel = transport();
    registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
    expect(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds).not.toContain("chujie_look");
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds).toContain("chujie_look");
      const result = await executeHarnessInvocation({toolId:"chujie_look",args:{mode:"screenshot"},userId:7,threadId:"thread-a"});
      expect(result.status).toBe("completed");
      expect(JSON.stringify(result)).not.toContain("YWJj");
      expect(getHarnessInvocationModelContent(result.id)?.blocks).toContainEqual(expect.objectContaining({type:"image",mimeType:"image/jpeg",data:"YWJj"}));
    }, channel);
  });
});
