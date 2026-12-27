const { contextBridge, ipcRenderer } = require("electron");
const path = require("path");
const fs = require("fs");
const { DESKTOP_BROWSER_CHANNELS } = require("./browser-channels.cjs");

function loadRuntimeConfig() {
  const candidates = [
    path.join(__dirname, "runtime.config.cjs"),
    path.join(__dirname, "..", "runtime.config.cjs"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }

  throw new Error(`Unable to locate runtime config. Checked: ${candidates.join(", ")}`);
}

const runtimeConfig = loadRuntimeConfig();
const backendUrl =
  process.env.UI_CHAT_BACKEND_URL ||
  `http://${runtimeConfig.backend.host}:${runtimeConfig.backend.port}`;
const desktopRuntime = {
  hostKind: "electron",
  platform: process.platform,
  isPackaged: process.env.NODE_ENV !== "development",
  backendUrl,
};

contextBridge.exposeInMainWorld("cloudServices", {
  status: token => ipcRenderer.invoke("cloud-services:status", token),
  refresh: token => ipcRenderer.invoke("cloud-services:refresh", token),
  change: (token, key, action) => ipcRenderer.invoke("cloud-services:change", token, key, action),
  brand: (token, appId) => ipcRenderer.invoke("cloud-services:brand", token, appId),
  subscribe: callback => {
    const listener = () => callback();
    ipcRenderer.on("cloud-services:changed", listener);
    return () => ipcRenderer.removeListener("cloud-services:changed", listener);
  },
});

contextBridge.exposeInMainWorld("cloudAccount", {
  status: () => ipcRenderer.invoke("cloud-account:status"),
  setLocalSession: token => ipcRenderer.invoke("cloud-account:local-session", token),
  retrySession: token => ipcRenderer.invoke("cloud-account:retry-session", token),
  signIn: (localAccessToken, reenroll) =>
    ipcRenderer.invoke("cloud-account:login", localAccessToken, reenroll),
  readHostPolicy: (localAccessToken) =>
    ipcRenderer.invoke("cloud-account:read-host-policy", localAccessToken),
  updateHostPolicy: (scopes, revision, localAccessToken) =>
    ipcRenderer.invoke("cloud-account:update-host-policy", localAccessToken, scopes, revision),
  cancelSignIn: token => ipcRenderer.invoke("cloud-account:cancel-login", token),
  enableRelay: (scopes, localAccessToken) => ipcRenderer.invoke("cloud-account:enable-relay", localAccessToken, scopes),
  disableRelay: localAccessToken => ipcRenderer.invoke("cloud-account:disable-relay", localAccessToken),
  resetLocalCredentials: token => ipcRenderer.invoke("cloud-account:reset-credentials", token),
  signOut: token => ipcRenderer.invoke("cloud-account:logout", token),
  subscribe: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on("cloud-account:changed", listener);
    return () => ipcRenderer.removeListener("cloud-account:changed", listener);
  },
});

contextBridge.exposeInMainWorld("desktopRuntime", desktopRuntime);

contextBridge.exposeInMainWorld("desktopShell", {
  openExternal: (url) => ipcRenderer.invoke("desktop:open-external", url),
  syncScheduleSession: (token) => ipcRenderer.invoke("schedule:session", token),
});

// A notification can open a cold window before React verifies the login.
// Keep only its latest opaque destination. The signed-in Host resolves it.
let pendingScheduleOpen;
const scheduleListeners = new Set();
const scheduleId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
ipcRenderer.on("mira:schedule:open", (_event, input) => {
  const { planId, occurrenceId } = input ?? {};
  const recent = input?.view === "recent";
  if (!recent && ![planId, occurrenceId].every(id => typeof id === "string" && scheduleId.test(id))) return;
  const target = recent ? { view: "recent" } : { planId, occurrenceId };
  if (!scheduleListeners.size) pendingScheduleOpen = target;
  for (const listener of scheduleListeners) listener(target);
});

contextBridge.exposeInMainWorld("desktopSchedule", {
  onOpen(listener) {
    if (typeof listener !== "function") throw new TypeError("Expected schedule listener");
    scheduleListeners.add(listener);
    if (pendingScheduleOpen) {
      const target = pendingScheduleOpen;
      pendingScheduleOpen = undefined;
      listener(target);
    }
    return () => scheduleListeners.delete(listener);
  },
});

contextBridge.exposeInMainWorld("desktopUserTerminal", {
  mount: (id,threadId,token,exitLabel) => require("./user-terminal-view.cjs").mount(id,threadId,token,exitLabel),
  close: id => require("./user-terminal-view.cjs").close(id),
});

contextBridge.exposeInMainWorld("desktopWorkspaceFiles", {
  perform: (target, action, localAccessToken) =>
    ipcRenderer.invoke("desktop-workspace-files:action", target, action, localAccessToken),
});

contextBridge.exposeInMainWorld("desktopBrowser", {
  acquire: (token) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.acquire, token),
  revoke: () => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.revoke),
  clearProfile: (lease) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.clearProfile, lease),
  readSettings: token => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.readSettings, token),
  updateProxy: (token, proxy) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.updateProxy, token, proxy),
  clearAccountProfile: token => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.clearAccountProfile, token),
  clearAccountCache: token => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.clearAccountCache, token),
  release: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.release, lease),
  navigate: (lease, url) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.navigate, lease, url),
  goBack: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.back, lease),
  goForward: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.forward, lease),
  reload: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.reload, lease),
  stop: (lease) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.stop, lease),
  present: (lease, bounds) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.present, lease, bounds),
  hide: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.hide, lease),
  plugins: (lease, site, request) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.plugins, lease, site, request),
  setControl: (lease,next) => ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.setControl,lease,next),
  getState: (lease) =>
    ipcRenderer.invoke(DESKTOP_BROWSER_CHANNELS.getState, lease),
  subscribe: (lease, callback) => {
    if (typeof lease !== "string" || typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, payload) => {
      if (payload?.lease === lease) callback(payload.state);
    };
    ipcRenderer.on(DESKTOP_BROWSER_CHANNELS.state, listener);
    return () =>
      ipcRenderer.removeListener(DESKTOP_BROWSER_CHANNELS.state, listener);
  },
  onObservationQuery: (callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, request) => {
      if (typeof request?.id !== "string") return;
      let result = null;
      try { result = callback({ threadId: request.threadId, profileId: request.profileId, ...(request.createTab === true ? {createTab:true,expiresAt:request.expiresAt} : {}) }); } catch { /* fail closed */ }
      ipcRenderer.send(DESKTOP_BROWSER_CHANNELS.observationReply, request.id, result);
    };
    ipcRenderer.on(DESKTOP_BROWSER_CHANNELS.observationQuery, listener);
    return () => ipcRenderer.removeListener(DESKTOP_BROWSER_CHANNELS.observationQuery, listener);
  },
  onOpenRequested: (lease, callback) => {
    if (typeof lease !== "string" || typeof callback !== "function") {
      return () => {};
    }
    const listener = (_event, payload) => {
      if (payload?.lease === lease && typeof payload.url === "string") {
        callback(payload.url);
      }
    };
    ipcRenderer.on(DESKTOP_BROWSER_CHANNELS.openRequested, listener);
    return () =>
      ipcRenderer.removeListener(
        DESKTOP_BROWSER_CHANNELS.openRequested,
        listener,
      );
  },
});
