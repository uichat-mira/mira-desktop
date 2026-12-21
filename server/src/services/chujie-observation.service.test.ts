import fs from "node:fs/promises";
import sharp from "sharp";
import { attachmentStorageService } from "@/services/attachment-storage.service.js";
import { EventEmitter } from "node:events";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository.js";
import { createInvocationInputHash } from "@/agent/approval-fingerprint.js";
import type { ToolInvocationContext } from "@/tools/core/definitions.js";
import { withLocalChujieAuthority, resolveChujieReadiness, observeChujie, interactChujie, currentChujieProfileBinding, captureLocalChujieAuthority } from "./chujie-observation.service.js";
import { evaluateInvocationApproval } from "@/tools/core/permissions.js";
import { chujieActTool } from "@/tools/native/chujie-act.tool.js";
import { chujieLookTool } from "@/tools/native/chujie-look.tool.js";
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
const screenshotData=(await sharp({create:{width:16,height:16,channels:3,background:"red"}}).jpeg().toBuffer()).toString("base64");
const scope = {token:"local-test-token",userId:7,threadId:"thread-a"};
const context = (userId = 7, threadId = "thread-a") => ({userId,threadId,signal:new AbortController().signal} as ToolInvocationContext);
beforeEach(()=>{
  resetDatabaseClients();
  const db=getSqlite();
  db.exec("CREATE TABLE IF NOT EXISTS browser_profile_identities (user_id INTEGER PRIMARY KEY, profile_id TEXT NOT NULL UNIQUE)");
  db.prepare("INSERT OR IGNORE INTO browser_profile_identities VALUES (?,?)").run(7,"10000000-0000-4000-8000-000000000001");
  browserSettingsRepository.updateApprovalMode("10000000-0000-4000-8000-000000000001","auto");
});
afterEach(() => {
  clearHarnessRegistry(); clearHarnessInvocations();
  vi.restoreAllMocks();
  resetDatabaseClients();
});
function transport(tabs = [{id:"target",status:"live"}],openable=false) {
  const channel = Object.assign(new EventEmitter(), { connected: true });
  const send = vi.fn((m: any, callback?: (error: null) => void) => {
    callback?.(null);
    if (m.type === "request") queueMicrotask(() => channel.emit("message", {
      channel:m.channel,type:"result",requestId:m.requestId,ok:true,
      result:m.mode === "tabs" ? {tabs,openable} : m.mode === "screenshot"
        ? {title:"fixture",screenshot:{mimeType:"image/jpeg",data:screenshotData,width:16,height:16,cropped:false}}
        : m.mode === "act" || m.mode === "open" ? {outcome:"dispatched",tabId:m.tabId ?? "created",observeAgain:true}
        : {title:"fixture",text:"observed fixture"},
    }, undefined));
    return true;
  });
  return Object.assign(channel, { send });
}
describe("local Chujie authority and Harness", () => {
  it("uses the read policy and current browser-domain auto-approval", () => {
    expect(evaluateInvocationApproval({definition:chujieLookTool.definition,args:{}}).type).toBe("allow");
    expect(evaluateInvocationApproval({definition:{...chujieLookTool.definition,domain:"browser_action"},args:{}}).type).toBe("allow");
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
      expect(await observeChujie(context(),"page")).toMatchObject({text:"observed fixture"});
    }, channel);
    expect(resolveChujieReadiness().state).toBe("unavailable");
    const empty = transport([]);
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveChujieReadiness().state).toBe("unavailable");
    }, empty);
  });
  it("keeps authority for the async driver only, renews exact profile, and never inherits into an unauthenticated nested scope",async()=>{
    const channel=transport();
    let late!:()=>Promise<unknown>;
    let renew:((token:string)=>Promise<boolean>)|undefined;
    await withLocalChujieAuthority(scope,async refresh=>{
      renew=refresh;
      expect(currentChujieProfileBinding()).toBe("10000000-0000-4000-8000-000000000001");
      await new Promise(r=>setTimeout(r,5));
      expect(await refresh!("remote")).toBe(false);
      expect(await refresh!("local-test-token")).toBe(true);
      await withLocalChujieAuthority({...scope,token:undefined},async()=>{
        expect(resolveChujieReadiness().state).toBe("unavailable");
        await expect(observeChujie(context(),"page")).rejects.toThrow("authorized");
      },channel);
      expect(await observeChujie(context(),"page")).toMatchObject({text:"observed fixture"});
      const bind=captureLocalChujieAuthority();
      await withLocalChujieAuthority({...scope,token:undefined},async()=>{
        expect(resolveChujieReadiness().state).toBe("unavailable");
        expect(await bind(()=>observeChujie(context(),"page"))).toMatchObject({text:"observed fixture"});
        expect(resolveChujieReadiness().state).toBe("unavailable");
      },channel);
      late=()=>bind(()=>observeChujie(context(),"page"));
    },channel);
    expect(await renew!("local-test-token")).toBe(false);
    await expect(late()).rejects.toThrow("authorized");
  });
  it("marks a dispatched action with a lost reply uncertain, without replay",async()=>{
    const channel=transport();
    registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
    await withLocalChujieAuthority(scope,async()=>{
      channel.send.mockImplementation((m:any,cb?:any)=>{
        cb?.(null);
        if(m.mode==="act")queueMicrotask(()=>channel.emit("disconnect"));
        return true;
      });
      const r=await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"target",action:{kind:"navigate",url:"https://example.com/"}},userId:7,threadId:"thread-a"});
      expect(r.status).toBe("failed");
      expect(r.error).toMatchObject({code:"chujie_outcome_uncertain",failureCode:"chujie_outcome_uncertain",retryable:false});
      expect(channel.send.mock.calls.filter(([m])=>m.mode==="act")).toHaveLength(1);
    },channel);
  });
  it("allows native actions only inside the authenticated current Thread and sends bounded action arguments through Harness", async () => {
    const channel = transport();
    registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
    const action = {kind:"navigate",url:"https://example.com/"} as const;
    await expect(interactChujie(context(),"target",action)).rejects.toThrow("authorized");
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds).toContain("chujie_act");
      await expect(interactChujie(context(7,"thread-b"),"target",action)).rejects.toThrow("authorized");
      const result = await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"target",action},userId:7,threadId:"thread-a"});
      expect(result.status).toBe("completed");
      expect(result.result).toMatchObject({outcome:"dispatched",tabId:"target"});
      expect(channel.send.mock.calls.at(-1)?.[0]).toMatchObject({mode:"act",tabId:"target",action});
    },channel);
  });
  it("exposes background navigation on an authorized live empty Workbench only",async()=>{
    const channel=transport([],true);
    registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
    await withLocalChujieAuthority(scope,async()=>{
      expect(resolveChujieReadiness().state).toBe("ready");
      const action={kind:"navigate",url:"https://example.com/"} as const;
      await expect(interactChujie(context(8),"new",action)).rejects.toThrow("authorized");
      await expect(interactChujie(context(),"new",{kind:"click",ref:"invalid"})).rejects.toThrow("navigate");
      const result=await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"new",action},userId:7,threadId:"thread-a"});
      expect(result.status).toBe("completed");
      expect(result.result).toMatchObject({tabId:"created",outcome:"dispatched"});
      expect(channel.send.mock.calls.at(-1)?.[0]).toMatchObject({mode:"open",action,threadId:"thread-a"});
      expect(channel.send.mock.calls.at(-1)?.[0]).not.toHaveProperty("tabId");
    },channel);
  });
  it("requires exact approval, and observation-only denies even previously approved native actions",async()=>{
    const channel=transport();
    const profile="10000000-0000-4000-8000-000000000001";
    registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
    registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
    const args={tabId:"target",action:{kind:"navigate",url:"https://example.com/"}};
    const input={toolId:"chujie_act",args,userId:7,threadId:"thread-a"};
    const exact=[{toolId:"chujie_act",inputHash:createInvocationInputHash(args)}];
    const count=()=>channel.send.mock.calls.filter(([m])=>m.mode==="act").length;
    await withLocalChujieAuthority(scope,async()=>{
      browserSettingsRepository.updateApprovalMode(profile,"confirm");
      expect(evaluateInvocationApproval({definition:chujieActTool.definition,args,userId:7}).type).toBe("require_approval");
      expect((await executeHarnessInvocation(input)).status).toBe("awaiting_approval");
      expect(count()).toBe(0);
      expect((await executeHarnessInvocation({...input,approvedInvocations:exact})).status).toBe("completed");
      expect(count()).toBe(1);
      expect((await executeHarnessInvocation({...input,args:{...args,action:{kind:"navigate",url:"https://example.com/other"}},approvedInvocations:exact})).status).toBe("awaiting_approval");
      browserSettingsRepository.updateApprovalMode(profile,"observe");
      expect(evaluateInvocationApproval({definition:chujieActTool.definition,args,userId:7}).type).toBe("deny");
      expect((await executeHarnessInvocation({...input,approvedInvocations:exact})).status).toBe("failed");
      expect(count()).toBe(1);
      expect((await executeHarnessInvocation({toolId:"chujie_look",args:{mode:"page",tabId:"target"},userId:7,threadId:"thread-a"})).status).toBe("completed");
    },channel);
  });
  it("dispatches native snapshot and scoped element operations through Harness",async()=>{
    const channel=transport();
    registerTool(chujieActTool,{resolveReadiness:resolveChujieReadiness});
    registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
    await withLocalChujieAuthority(scope,async()=>{
      const count=channel.send.mock.calls.length;
      expect(await observeChujie(context(),"snapshot","target")).toMatchObject({text:"observed fixture"});
      expect(await interactChujie(context(),"target",{kind:"click",ref:"10000000-0000-4000-8000-000000000001:1"})).toMatchObject({outcome:"dispatched"});
      expect((await executeHarnessInvocation({toolId:"chujie_look",args:{mode:"snapshot",tabId:"target"},userId:7,threadId:"thread-a"})).status).toBe("completed");
      expect((await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"target",action:{kind:"click",ref:"10000000-0000-4000-8000-000000000001:1"}},userId:7,threadId:"thread-a"})).status).toBe("completed");
      expect(channel.send.mock.calls).toHaveLength(count+4);
      for(const action of [
        {kind:"plugin",pluginAction:"status",id:"example"},
        {kind:"plugin",pluginAction:"request",id:"example",name:"Example",version:1,selector:"h2",script:"return {lines:rows};"},
        {kind:"click",x:20,y:30},{kind:"move",x:20,y:30},{kind:"scroll",x:10,y:10,deltaX:0,deltaY:100},{kind:"drag",x:20,y:30,toX:50,toY:60},{kind:"type",text:"native text"},{kind:"press",key:"Tab",code:"Tab",keyCode:9,modifiers:0},{kind:"zoom",factor:1.25}]){
        const result=await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"target",action},userId:7,threadId:"thread-a"});
        expect(result.status).toBe("completed");
        expect(channel.send.mock.calls.at(-1)?.[0]).toMatchObject({mode:"act",tabId:"target",action});
      }
    },channel);
  });
  it("discloses and executes through Harness, with images confined to model content", async () => {
    const channel = transport();
    registerTool(chujieLookTool,{resolveReadiness:resolveChujieReadiness});
    expect(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds).not.toContain("chujie_look");
    await withLocalChujieAuthority(scope, async () => {
      expect(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds).toContain("chujie_look");
      const result = await executeHarnessInvocation({toolId:"chujie_look",args:{mode:"screenshot"},userId:7,threadId:"thread-a"});
      expect(result.status).toBe("completed");
      expect(JSON.stringify(result)).not.toContain(screenshotData);
      const stored=(result.result as {screenshot:{path:string,fileId:string}}).screenshot;
      try {expect(await fs.readFile(stored.path)).toEqual(Buffer.from(screenshotData,"base64"));}
      finally {await attachmentStorageService.remove(stored.fileId+".jpg");}
      expect(getHarnessInvocationModelContent(result.id)?.blocks).toContainEqual(expect.objectContaining({type:"image",mimeType:"image/jpeg",data:screenshotData}));
    }, channel);
  });
});
