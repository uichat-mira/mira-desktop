"use strict";

const { randomUUID } = require("node:crypto");
const { DESKTOP_BROWSER_CHANNELS, validBrowserAction } = require("./browser-host.cjs");

const CHANNEL = "mira:chujie:observe:v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODES = new Set(["tabs", "page", "snapshot", "screenshot", "act", "open"]);
const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bounded = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;
const uuid = (v) => typeof v === "string" && UUID.test(v);
const validRequest = (m) => record(m) && m.channel === CHANNEL && m.type === "request" &&
  uuid(m.requestId) && uuid(m.profileId) && bounded(m.threadId, 256) &&
  MODES.has(m.mode) && (m.tabId === undefined || bounded(m.tabId, 300)) &&
  (m.mode === "act" ? bounded(m.tabId,300) && validBrowserAction(m.action) :
    m.mode === "open" ? m.tabId === undefined && validBrowserAction(m.action) && m.action.kind === "navigate" : m.action === undefined) &&
  Object.keys(m).every(k => ["channel", "type", "requestId", "profileId", "threadId", "mode", "tabId", "action"].includes(k));

function attachBrowserObservationIpc({ child, ipcMain, host, getMainWindow }) {
  const pending = new Map();
  const queries = new Map();
  let disposed = false;
  const send = (m) => {
    if (!disposed && child.connected) {
      try { child.send(m, () => {}); } catch { /* child exited */ }
    }
  };
  const validWindow = (window) => window && !window.isDestroyed() && !window.webContents.isDestroyed() &&
    getMainWindow() === window;
  const finishQuery = (id, error, value) => {
    const q = queries.get(id);
    if (!q) return;
    queries.delete(id);
    clearTimeout(q.timer);
    q.signal.removeEventListener("abort", q.abort);
    if (error) q.reject(error); else q.resolve(value);
  };
  const query = (window, request, signal, createTab = false) => new Promise((resolve, reject) => {
    if (signal.aborted || !validWindow(window)) { reject(new Error("Browser unavailable")); return; }
    const id = randomUUID();
    const abort = () => finishQuery(id, new Error("Browser observation cancelled"));
    const timer = setTimeout(() => finishQuery(id, new Error("Browser Workbench unavailable")), 1500);
    queries.set(id, { window, resolve, reject, timer, signal, abort });
    signal.addEventListener("abort", abort, { once: true });
    try {
      window.webContents.send(DESKTOP_BROWSER_CHANNELS.observationQuery, {
        id, threadId: request.threadId, profileId: request.profileId, ...(createTab ? {createTab:true,expiresAt:Date.now()+1000} : {}),
      });
    } catch { finishQuery(id, new Error("Browser Workbench unavailable")); }
  });
  const onReply = (event, id, value) => {
    const q = queries.get(id);
    if (!q || !validWindow(q.window) || event.sender !== q.window.webContents ||
        event.senderFrame !== q.window.webContents.mainFrame) return;
    if (!record(value) || !Array.isArray(value.tabs) || value.tabs.length > 200 ||
        (value.activeTabId !== null && !bounded(value.activeTabId, 300))) {
      finishQuery(id, new Error("Browser Workbench unavailable")); return;
    }
    const ids = new Set();
    for (const tab of value.tabs) {
      if (!record(tab) || !bounded(tab.id, 300) || ids.has(tab.id) ||
          typeof tab.title !== "string" || tab.title.length > 512 ||
          (tab.url !== null && !bounded(tab.url, 16384)) ||
          !["live", "checkpoint", "unavailable"].includes(tab.status) ||
          (tab.status === "live" ? !bounded(tab.lease, 160) : tab.lease !== null)) {
        finishQuery(id, new Error("Invalid Workbench browser target")); return;
      }
      ids.add(tab.id);
    }
    if ((value.createdTabId !== undefined && !ids.has(value.createdTabId)) || (value.activeTabId !== null && !ids.has(value.activeTabId))) {
      finishQuery(id, new Error("Invalid Workbench active target")); return;
    }
    finishQuery(id, null, value);
  };
  ipcMain.on(DESKTOP_BROWSER_CHANNELS.observationReply, onReply);
  const observe = async (request, signal) => {
    const window = getMainWindow();
    if (!validWindow(window)) throw new Error("Browser Workbench unavailable");
    const revision = host.getScopeRevision();
    const controlAtRequest = host.getControlRevision();
    const assertCurrent = () => {
      const owner = host.getActiveOwner();
      if (disposed || signal.aborted || !validWindow(window) ||
          revision !== host.getScopeRevision() || (owner !== null && owner !== request.profileId)) {
        throw new Error("Browser account or target changed");
      }
    };
    assertCurrent();
    const getTargets = async () => {
      const projection = await query(window, request, signal);
      assertCurrent();
      return projection;
    };
    const current = await getTargets();
    if (request.mode === "tabs") {
      return { openable: current.openable === true, activeTabId: current.activeTabId, tabs: current.tabs.map(tab => {
        const { id, title, url, status, lease } = tab;
        if (status === "live") {
          if (host.getActiveOwner() !== request.profileId || !host.hasLease(lease)) {
            return { id, title, url: null, status: "unavailable" };
          }
          const state = host.getState(lease);
          const human = state.control !== "ai";
          return { id, title: human ? "Human-controlled tab" : state.title.slice(0,512), url: human ? null : state.url, control:state.control, status:state.crashed ? "unavailable" : "live" };
        }
        return { id, title, url, status };
      }) };
    }
    if (request.mode === "open") {
      if (current.openable !== true || !host.canNavigate(request.action.url)) return {outcome:"rejected",reason:"background_tab_unavailable"};
      const created = await query(window,request,signal,true);
      assertCurrent();
      const id = created.createdTabId;
      if (!id || current.tabs.some(tab=>tab.id===id)) throw new Error("Background tab creation not confirmed");
      const deadline = Date.now()+4000;
      let target;
      do {
        const projection = await getTargets();
        target = projection.tabs.find(tab=>tab.id===id);
        if (!target || target.status === "checkpoint") throw new Error("Background tab removed");
        if (target.status === "live") break;
        await new Promise(resolve=>setTimeout(resolve,80));
      } while (Date.now()<deadline);
      if (target?.status !== "live" || host.getActiveOwner() !== request.profileId || !host.hasLease(target.lease)) throw new Error("Background tab unavailable");
      assertCurrent();
      // Only the newly created, still-unclaimed blank occurrence can be
      // assigned to AI by this authorized open operation.
      const fresh=host.getState(target.lease);
      if (fresh.control!=="human" || fresh.controlRevision!==0 || fresh.url!==null || fresh.loading) throw new Error("New tab already changed");
      if (!await host.setControl(target.lease,"ai")) throw new Error("New tab control unavailable");
      const claimed=host.getState(target.lease);
      if(claimed.control!=="ai") throw new Error("New tab control changed");
      assertCurrent();
      host.prepareBackground(target.lease,window.contentView);
      const result = await host.interact(target.lease,request.action,{signal});
      const after = await getTargets();
      if (!after.tabs.some(tab=>tab.id===id && tab.lease===target.lease && tab.status==="live") || !host.hasLease(target.lease)) throw new Error("Background tab changed");
      const afterControl=host.getState(target.lease);
      if(afterControl.control!=="ai" || afterControl.controlRevision!==claimed.controlRevision) return {tabId:id,outcome:"uncertain",reason:"control_changed_after_dispatch",control:afterControl.control};
      return {tabId:id,...result};
    }
    const target = current.tabs.find(tab => tab.id === (request.tabId ?? current.activeTabId));
    if (!target || target.status !== "live" || host.getActiveOwner() !== request.profileId ||
        !host.hasLease(target.lease)) {
      if(request.mode==="act")return {outcome:"rejected",reason:"live_tab_required"};
      throw new Error("Select a live Browser tab; checkpoints require manual restore");
    }
    const control = host.getState(target.lease);
    if (control.control !== "ai" || control.controlRevision > controlAtRequest) {
      return {tabId:target.id,outcome:"rejected",reason:control.control==="ai"?"control_changed":"human_control",control:control.control};
    }
    if (request.mode === "act") {
      const result = await host.interact(target.lease,request.action,{signal});
      const after = await getTargets();
      if (!after.tabs.some(tab => tab.id === target.id && tab.lease === target.lease && tab.status === "live") ||
          !host.hasLease(target.lease) || host.getActiveOwner() !== request.profileId) {
        throw new Error("Browser action target changed; effect may be uncertain");
      }
      const afterControl=host.getState(target.lease);
      if (afterControl.control !== "ai" || afterControl.controlRevision !== control.controlRevision) {
        return {tabId:target.id,outcome:"uncertain",reason:"control_changed_after_dispatch",control:afterControl.control};
      }
      return {tabId:target.id,...result};
    }
    const before = await host.prepareObservation(target.lease,{signal});
    assertCurrent();
    const readyControl = host.getState(target.lease);
    if (readyControl.control !== "ai" || readyControl.controlRevision !== control.controlRevision)
      return {tabId:target.id,outcome:"rejected",reason:"control_changed",control:readyControl.control};
    const result = await host.observe(target.lease, request.mode, { signal });
    const after = await getTargets();
    if (!after.tabs.some(tab => tab.id === target.id && tab.lease === target.lease && tab.status === "live") ||
        !host.hasLease(target.lease) || host.getActiveOwner() !== request.profileId) {
      throw new Error("Browser target changed");
    }
    const afterControl=host.getState(target.lease);
    if (afterControl.control !== "ai" || afterControl.controlRevision !== control.controlRevision) {
      return {tabId:target.id,outcome:"rejected",reason:"control_changed",control:afterControl.control};
    }
    const identity = host.getObservationIdentity(target.lease);
    if (identity.revision !== before.revision || identity.url !== before.url ||
        (result.snapshotId && identity.snapshotId !== result.snapshotId)) {
      throw new Error("Browser observation target changed");
    }
    return { tabId: target.id, ...result };
  };
  const onMessage = (m) => {
    if (disposed || !record(m) || m.channel !== CHANNEL) return;
    if (m.type === "cancel" && uuid(m.requestId) && Object.keys(m).length === 3) {
      pending.get(m.requestId)?.abort(); return;
    }
    if (!validRequest(m) || pending.has(m.requestId)) return;
    if (pending.size >= 4) {
      send({ channel: CHANNEL, type: "result", requestId: m.requestId, ok: true, result:{outcome:"rejected",reason:"browser_busy"} }); return;
    }
    const controller = new AbortController();
    pending.set(m.requestId, controller);
    const timer = setTimeout(() => controller.abort(), 10000);
    void observe(m, controller.signal).then(result => {
      if (!controller.signal.aborted) send({ channel: CHANNEL, type: "result", requestId: m.requestId, ok: true, result });
      else send({ channel: CHANNEL, type: "result", requestId: m.requestId, ok: false });
    }, () => send({ channel: CHANNEL, type: "result", requestId: m.requestId, ok: false }))
      .finally(() => { clearTimeout(timer); pending.delete(m.requestId); });
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    child.off("message", onMessage);
    child.off("disconnect", dispose);
    ipcMain.removeListener(DESKTOP_BROWSER_CHANNELS.observationReply, onReply);
    for (const controller of pending.values()) controller.abort();
    pending.clear();
  };
  child.on("message", onMessage);
  child.on("disconnect", dispose);
  return { dispose };
}

module.exports = { CHANNEL, attachBrowserObservationIpc };
