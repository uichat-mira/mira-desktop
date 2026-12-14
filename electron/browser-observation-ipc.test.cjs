"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");
const { CHANNEL, attachBrowserObservationIpc } = require("./browser-observation-ipc.cjs");
const { DESKTOP_BROWSER_CHANNELS: C } = require("./browser-host.cjs");
const PROFILE = "10000000-0000-4000-8000-000000000001";
const OTHER = "10000000-0000-4000-8000-000000000002";
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const child = new EventEmitter(), ipcMain = new EventEmitter(), sent = [], queried = [];
  child.connected = true; child.send = m => sent.push(m);
  const wc = { mainFrame: {}, isDestroyed: () => false, send: (channel, payload) => {
    assert.equal(channel, C.observationQuery); queried.push(payload);
    if (autoReply) {
      if (payload.createTab) {
        targets = {...targets, createdTabId:"new-target",tabs:[...targets.tabs,{id:"new-target",title:"",url:null,status:"live",lease:"mira-browser:new"}]};
      }
      respond(payload);
    }
  } };
  const window = { isDestroyed: () => false, webContents: wc };
  let owner = PROFILE, revision = 0, navigation = 0, autoReply = true, controlRevision=0;
  const control=new Map([["mira-browser:owned",{control:"ai",controlRevision:0}]]);
  const setControl=(lease,next)=>{control.set(lease,{control:next,controlRevision:++controlRevision});return true;};
  let targets = { openable:true, activeTabId: "surface-occurrence:1", tabs: [
    { id: "surface-occurrence:1", title: "A", url: "https://example.com/", status: "live", lease: "mira-browser:owned" },
    { id: "checkpoint:1", title: "Dormant", url: "https://example.org/", status: "checkpoint", lease: null },
  ] };
  let actionCalls = [], observeCalls = [], observed = Promise.resolve({ url: "https://example.com/", title: "A", text: "fixture" });
  const host = { getScopeRevision: () => revision, getActiveOwner: () => owner,
    hasLease: lease => ["mira-browser:owned","mira-browser:new"].includes(lease),
    canNavigate: url=>url.startsWith("https://"), prepareBackground:()=>{},
    getControlRevision:()=>controlRevision, setControl,
    getState: lease => ({ title:"A",url:lease==="mira-browser:new"?null:"https://example.com/",...(control.get(lease)??{control:"human",controlRevision:0}) }),
    prepareObservation: async () => ({ revision: navigation, url: "https://example.com/", snapshotId: null }),
    getObservationIdentity: () => ({ revision: navigation, url: "https://example.com/", snapshotId: null }),
    observe: (lease, mode, {signal}) => { observeCalls.push({lease, mode, signal}); return observed; },
    interact: async (lease,action,{signal}) => { actionCalls.push({lease,action,signal}); return {outcome:"dispatched",observeAgain:true}; },
  };
  const bridge = attachBrowserObservationIpc({child, ipcMain, host, getMainWindow: () => window});
  function respond(q, event = { sender: wc, senderFrame: wc.mainFrame }, value = q.threadId === "thread-a" && q.profileId === PROFILE ? targets : null) {
    ipcMain.emit(C.observationReply, event, q.id, value);
  }
  function request(mode, fields = {}) {
    const requestId = randomUUID();
    child.emit("message", {channel: CHANNEL, type: "request", requestId, profileId: PROFILE, threadId: "thread-a", mode, ...fields});
    return requestId;
  }
  return { child, ipcMain, sent, queried, wc, request, respond, observeCalls, actionCalls, bridge,
    setControl:next=>setControl("mira-browser:owned",next),
    setOwner: value => {owner = value; revision++;}, setTargets: value => {targets = value;},
    reload: () => {navigation++;}, setObserved: value => {observed = value;}, setAutoReply: value => {autoReply = value;} };
}
test("lists only scoped Workbench tabs without exposing leases; checkpoint cannot observe", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  const id = f.request("tabs"); await tick();
  assert.equal(f.sent[0].requestId, id);
  assert.equal(f.sent[0].ok, true);
  assert.deepEqual(f.sent[0].result.tabs.map(tab => tab.status), ["live", "checkpoint"]);
  assert.doesNotMatch(JSON.stringify(f.sent), /mira-browser:owned/);
  f.request("snapshot", {tabId:"checkpoint:1"}); await tick();
  assert.equal(f.sent[1].ok, false); assert.equal(f.observeCalls.length, 0);
  f.request("snapshot", {threadId:"thread-b"}); await tick();
  assert.equal(f.sent[2].ok, false); assert.equal(f.observeCalls.length, 0);
  f.request("snapshot", {profileId:OTHER}); await tick();
  assert.equal(f.sent[3].ok, false); assert.equal(f.observeCalls.length, 0);
});
test("reads only the selected live lease and confirms membership again", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  f.request("snapshot"); await tick();
  assert.equal(f.sent[0].ok, true); assert.equal(f.sent[0].result.text, "fixture");
  assert.equal(f.queried.length, 2); assert.equal(f.observeCalls[0].lease, "mira-browser:owned");
  assert.doesNotMatch(JSON.stringify(f.sent), /mira-browser:owned/);
});
test("drops results if membership changes while native observation is in flight", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  let release; f.setObserved(new Promise(resolve => { release = resolve; }));
  f.request("snapshot"); await tick();
  f.setTargets({activeTabId:null,tabs:[]}); release({text:"private fixture"}); await tick();
  assert.equal(f.sent[0].ok, false); assert.doesNotMatch(JSON.stringify(f.sent), /private fixture/);
});
test("rejects a same-URL navigation during the final membership query", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  f.setAutoReply(false);
  f.request("page"); f.respond(f.queried[0]); await tick();
  assert.equal(f.queried.length, 2);
  f.reload(); f.respond(f.queried[1]); await tick();
  assert.equal(f.sent[0].ok, false);
});
test("cancellation and account switch fail closed, and forged renderer frames cannot answer", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  f.setAutoReply(false);
  const id = f.request("page");
  f.respond(f.queried[0], {sender:f.wc,senderFrame:{}});
  await tick(); assert.equal(f.observeCalls.length, 0); assert.equal(f.sent.length, 0);
  f.child.emit("message",{channel:CHANNEL,type:"cancel",requestId:id}); await tick();
  assert.equal(f.sent[0].ok, false);
  f.request("page"); f.setOwner(OTHER); f.respond(f.queried.at(-1)); await tick();
  assert.equal(f.sent[1].ok, false); assert.equal(f.observeCalls.length, 0);
});

test("action is dispatched only to an explicitly scoped live Tab, never a foreign or checkpoint Tab", async t => {
  const f = fixture(); t.after(() => f.bridge.dispose());
  const action = {kind:"navigate",url:"https://example.org/"};
  f.request("act",{tabId:"checkpoint:1",action}); await tick();
  f.request("act",{tabId:"surface-occurrence:1",threadId:"thread-b",action}); await tick();
  assert.equal(f.actionCalls.length,0);
  assert.equal(f.sent[0].ok,true); assert.deepEqual(f.sent[0].result,{outcome:"rejected",reason:"live_tab_required"}); assert.equal(f.sent[1].ok,false);
  f.request("act",{tabId:"surface-occurrence:1",action}); await tick();
  assert.equal(f.sent[2].ok,true);
  assert.equal(f.actionCalls[0].lease,"mira-browser:owned");
  assert.doesNotMatch(JSON.stringify(f.sent[2]),/mira-browser:owned/);
  f.request("act",{tabId:"surface-occurrence:1",action:{kind:"click",ref:"arbitrary selector"}}); await tick();
  assert.equal(f.actionCalls.length,1);
});

test("new background tab is created only in the requested authorized Thread and never exposes its lease",async t=>{
  const f=fixture();t.after(()=>f.bridge.dispose());
  f.request("open",{action:{kind:"navigate",url:"file:///blocked"}});await tick();
  assert.equal(f.sent[0].ok,true);
  assert.deepEqual(f.sent[0].result,{outcome:"rejected",reason:"background_tab_unavailable"});
  assert.equal(f.queried.some(q=>q.createTab),false);
  f.request("open",{threadId:"thread-b",action:{kind:"navigate",url:"https://example.com/"}});await tick();
  assert.equal(f.sent[1].ok,false);
  f.request("open",{action:{kind:"navigate",url:"https://example.com/"}});await tick();
  assert.equal(f.sent[2].ok,true);
  assert.equal(f.sent[2].result.tabId,"new-target");
  assert.equal(f.actionCalls.length,1);
  assert.equal(f.actionCalls[0].lease,"mira-browser:new");
  assert.doesNotMatch(JSON.stringify(f.sent[2]),/mira-browser:new/);
});

test("human control redacts page data, rejects observe/action and drops pre-handoff queued work",async t=>{
 const f=fixture();t.after(()=>f.bridge.dispose());
 f.setControl("human");
 f.request("tabs");await tick();
 assert.equal(f.sent[0].result.tabs[0].control,"human");
 assert.equal(f.sent[0].result.tabs[0].url,null);
 f.request("snapshot");await tick();
 assert.equal(f.sent[1].result.reason,"human_control");assert.equal(f.observeCalls.length,0);
 f.request("act",{tabId:"surface-occurrence:1",action:{kind:"navigate",url:"https://example.com/"}});await tick();
 assert.equal(f.sent[2].result.reason,"human_control");assert.equal(f.actionCalls.length,0);
 f.setControl("ai");f.setAutoReply(false);
 f.request("act",{tabId:"surface-occurrence:1",action:{kind:"navigate",url:"https://example.com/"}});
 f.setControl("human");f.setControl("ai");
 f.respond(f.queried.at(-1));await tick();
 assert.equal(f.sent[3].result.reason,"control_changed");assert.equal(f.actionCalls.length,0);
});

test("capacity rejection is known before native dispatch",async t=>{
 const f=fixture();t.after(()=>f.bridge.dispose());
 f.setAutoReply(false);
 const action={kind:"navigate",url:"https://example.com/"};
 for(let i=0;i<4;i++)f.request("act",{tabId:"surface-occurrence:1",action});
 f.request("act",{tabId:"surface-occurrence:1",action});
 assert.equal(f.queried.length,4);
 assert.equal(f.actionCalls.length,0);
 assert.equal(f.sent[0].ok,true);
 assert.deepEqual(f.sent[0].result,{outcome:"rejected",reason:"browser_busy"});
});
