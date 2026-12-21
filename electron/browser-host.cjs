"use strict";

const { randomUUID: defaultRandomUUID } = require("node:crypto");
const { observePageSelection, snapshotContents, captureContents, withObservationDeadline } = require("./browser-observe.cjs");
const {nativeAction,isCurrentNativeElement} = require("./browser-native-action.cjs");

// Fixed native input shapes; the Tab lease, not an AX role, authorizes input.
const REF = /^[0-9a-f-]{36}:[1-9][0-9]{0,2}$/i;
const exact = (obj, keys) => Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));
const number = n => typeof n === "number" && Number.isFinite(n);
const point = (x,y) => [x,y].every(n=>number(n)&&n>=0);
function validBrowserAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  if (a.kind === "plugin") {
    const fields = ["kind","pluginAction","id"];
    if (typeof a.id !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(a.id)) return false;
    if (a.pluginAction === "status" || a.pluginAction === "withdraw") return exact(a, fields);
    return (a.pluginAction === "test" || a.pluginAction === "request") &&
      exact(a, [...fields,"name","selector","script","version"]) && Number.isSafeInteger(a.version) &&
      typeof a.name === "string" && a.name.length <= 64 && typeof a.selector === "string" &&
      a.selector.length <= 160 && typeof a.script === "string" && a.script.length <= 32768;
  }
  if (a.kind === "navigate") return exact(a,["kind","url"]) && typeof a.url === "string" && a.url.length > 0 && a.url.length <= 16384;
  if (a.kind === "click" && exact(a,["kind","ref"])) return typeof a.ref === "string" && REF.test(a.ref);
  if (a.kind === "fill") return exact(a,["kind","ref","value"]) && typeof a.ref === "string" && REF.test(a.ref) && typeof a.value === "string" && a.value.length <= 4000;
  if (a.kind === "click" || a.kind === "move") return exact(a,["kind","x","y"]) && point(a.x,a.y);
  if (a.kind === "scroll") return exact(a,["kind","x","y","deltaX","deltaY"]) && point(a.x,a.y) && [a.deltaX,a.deltaY].every(n=>number(n)&&Math.abs(n)<=2000) && (a.deltaX!==0 || a.deltaY!==0);
  if (a.kind === "drag") return exact(a,["kind","x","y","toX","toY"]) && point(a.x,a.y) && point(a.toX,a.toY);
  if (a.kind === "type") return exact(a,["kind","text"]) && typeof a.text==="string" && a.text.length>0 && a.text.length<=4000;
  if (a.kind === "press") return exact(a,["kind","key","code","keyCode","modifiers"]) && typeof a.key==="string" && a.key.length>0 && a.key.length<=64 && typeof a.code==="string" && a.code.length>0 && a.code.length<=64 && Number.isInteger(a.keyCode) && a.keyCode>=0 && a.keyCode<=255 && Number.isInteger(a.modifiers) && a.modifiers>=0 && a.modifiers<=15;
  if (a.kind === "zoom") return exact(a,["kind","factor"]) && number(a.factor) && a.factor>=0.5 && a.factor<=3;
  return false;
}

const DESKTOP_BROWSER_PROFILE_ID = "default";
const MAX_BROWSER_URL_LENGTH = 16 * 1024;

const DESKTOP_BROWSER_CHANNELS = Object.freeze({
  acquire: "desktop-browser:acquire",
  revoke: "desktop-browser:revoke",
  clearProfile: "desktop-browser:clear-profile",
  readSettings: "desktop-browser:read-settings",
  updateProxy: "desktop-browser:update-proxy",
  clearAccountProfile: "desktop-browser:clear-account-profile",
  clearAccountCache: "desktop-browser:clear-account-cache",
  release: "desktop-browser:release",
  navigate: "desktop-browser:navigate",
  back: "desktop-browser:back",
  forward: "desktop-browser:forward",
  reload: "desktop-browser:reload",
  stop: "desktop-browser:stop",
  present: "desktop-browser:present",
  hide: "desktop-browser:hide",
  state: "desktop-browser:state",
  getState: "desktop-browser:get-state",
  setControl: "desktop-browser:set-control",
  plugins: "desktop-browser:plugins",
  openRequested: "desktop-browser:open-requested",
  observationQuery: "desktop-browser:observation-query",
  observationReply: "desktop-browser:observation-reply",
});

function parseBrowserUrl(input, applicationUrl) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_BROWSER_URL_LENGTH) return null;

  let target;
  try {
    target = new URL(trimmed);
  } catch {
    return null;
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") return null;
  if (target.username || target.password) return null;

  if (typeof applicationUrl === "string" && applicationUrl) {
    try {
      const applicationOrigin = new URL(applicationUrl).origin;
      if (applicationOrigin !== "null" && target.origin === applicationOrigin) {
        return null;
      }
    } catch {
      // An unavailable application URL must never broaden browser access.
    }
  }

  return target.href;
}

function normalizeBrowserBounds(bounds) {
  if (!bounds || typeof bounds !== "object") return null;

  const values = ["x", "y", "width", "height"].map((key) => Number(bounds[key]));
  if (values.some((value) => !Number.isFinite(value))) return null;

  const [x, y, width, height] = values.map((value) => Math.round(value));
  if (x < 0 || y < 0 || width <= 0 || height <= 0) return null;
  if (x > 100000 || y > 100000 || width > 100000 || height > 100000) {
    return null;
  }

  return { x, y, width, height };
}

function browserState(record) {
  const contents = record.view.webContents;
  const ownership = {control:record.control,controlRevision:record.controlRevision};
  if (contents.isDestroyed()) {
    return {
      ...ownership,
      url: null,
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      crashed: true,
      error:
        record.error ?? {
          code: "destroyed",
          description: "Browser page was destroyed",
        },
    };
  }

  const currentUrl = contents.getURL();
  return {
    ...ownership,
    url:
      typeof currentUrl === "string" &&
      currentUrl !== "" &&
      currentUrl !== "about:blank"
        ? currentUrl
        : null,
    title: contents.getTitle() || "",
    loading: !record.crashed && contents.isLoading(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    crashed: record.crashed,
    error: record.error,
  };
}

function configureProfileSession(profileSession) {
  profileSession.setPermissionCheckHandler(() => false);
  profileSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  );

  const cancelDownload = (event) => {
    event.preventDefault();
  };
  profileSession.on("will-download", cancelDownload);

  return () => {
    profileSession.removeListener("will-download", cancelDownload);
    profileSession.setPermissionCheckHandler(null);
    profileSession.setPermissionRequestHandler(null);
  };
}

// Revalidate at the native boundary; no arbitrary proxy rules or credentials.
function browserProxyConfig(proxy) {
  if (!proxy || typeof proxy !== "object" || Array.isArray(proxy)) throw new Error("Invalid browser proxy");
  if ((proxy.mode === "system" || proxy.mode === "direct") && Object.keys(proxy).length === 1) return { mode: proxy.mode };
  if ((proxy.mode !== "http" && proxy.mode !== "socks5") || Object.keys(proxy).length !== 3 ||
      typeof proxy.host !== "string" || proxy.host.length > 253 || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(proxy.host) ||
      !Number.isInteger(proxy.port) || proxy.port < 1 || proxy.port > 65535) throw new Error("Invalid browser proxy");
  return { mode: "fixed_servers", proxyRules: proxy.mode + "://" + proxy.host + ":" + proxy.port };
}

function createDesktopBrowserHost({
  WebContentsView,
  View,
  session,
  pluginRoot,
  getApplicationUrl = () => "",
  emit = () => {},
  randomUUID = defaultRandomUUID,
}) {
  if (typeof WebContentsView !== "function") {
    throw new Error("WebContentsView is required");
  }
  if (!session || typeof session.fromPartition !== "function") {
    throw new Error("Electron session module is required");
  }

  if (typeof View !== "function") throw new Error("Electron View is required");

  // Only a Main-verified local user can select a profile. Keep the Session
  // security handlers installed for the host lifetime, including while signed out.
  const profiles = new Map();
  const records = new Map();
  let activeOwner = null;
  let scopeRevision = 0;
  let controlRevision = 0;
  let clearing = false;
  let disposed = false;

  const profileFor = (owner) => {
    let profile = profiles.get(owner);
    if (!profile) {
      const partition = `persist:mira-browser-v1-user-${owner}`;
      const nativeSession = session.fromPartition(partition);
      profile = { partition, nativeSession, cleanup: configureProfileSession(nativeSession) };
      profiles.set(owner, profile);
    }
    return profile;
  };

  const emitState = (record, state) => {
    if (record.released || disposed) return;
    emit(DESKTOP_BROWSER_CHANNELS.state, {
      lease: record.lease,
      state: state ?? browserState(record),
    });
  };

  const blockNavigation = (record, event) => {
    event.preventDefault();
    record.error = {
      code: "blocked",
      description: "Navigation blocked by browser policy",
    };
    emitState(record);
  };

  const invalidateObservation = (record) => {
    record.navigationRevision += 1;
    record.snapshot = null;
  };

  // A native sibling, not page CSS or a second renderer, intercepts physical
  // pointer routing while the user watches AI work. Hidden/unmounted pages
  // have no physical pointer target. Keep keyboard protection independently.
  const removePointerShield = record => {
    if (!record.pointerShield) return;
    record.pointerShield.setVisible(false);
    record.parentView?.removeChildView(record.pointerShield);
  };
  const syncPointerShield = record => {
    if (!record.parentView || !record.visible || record.control === "human") {
      removePointerShield(record);
      return;
    }
    if (!record.pointerShield) {
      record.pointerShield = new View();
      record.pointerShield.setBackgroundColor("#00000000");
    }
    record.pointerShield.setBounds(record.bounds);
    record.parentView.addChildView(record.pointerShield);
    record.pointerShield.setVisible(true);
  };
  const pointerIsolated = record => {
    if (!record.parentView || !record.view.getVisible()) return true;
    const children = record.parentView.children;
    const shield = record.pointerShield;
    const a=record.view.getBounds(), b=shield?.getBounds();
    return Boolean(shield?.getVisible() && b && a &&
      ["x","y","width","height"].every(key=>a[key]===b[key]) && children.includes(record.view) &&
      children.indexOf(shield) > children.indexOf(record.view));
  };

  const installWebContentsPolicy = (record) => {
    const contents = record.view.webContents;

    contents.on("before-input-event", event => {
      if (record.control !== "human") event.preventDefault();
    });
    contents.on("before-mouse-event", event => {
      if (record.control !== "human" && !pointerIsolated(record)) event.preventDefault();
    });

    contents.setWindowOpenHandler(({ url, postBody }) => {
      const approved = parseBrowserUrl(url, getApplicationUrl());
      // A hidden AI click may request a new window. Report the native denial
      // to that action only; do not create a Tab or replay the request here.
      if (record.control !== "human" && !record.visible) {
        const popups=record.actionPopups;
        if (record.control === "ai" && popups && popups.length < 4) {
          popups.push(!approved ? {reason:"popup_url_blocked"} :
            postBody ? {reason:"popup_post_unsupported"} :
            {reason:"background_popup_denied",url:approved});
        }
        return {action:"deny"};
      }
      if (approved) {
        emit(DESKTOP_BROWSER_CHANNELS.openRequested, {
          lease: record.lease,
          url: approved,
        });
      }
      return { action: "deny" };
    });

    contents.on("will-navigate", (details) => {
      if (!parseBrowserUrl(details.url, getApplicationUrl())) {
        blockNavigation(record, details);
      }
    });

    contents.on("will-redirect", (details) => {
      if (!parseBrowserUrl(details.url, getApplicationUrl())) {
        blockNavigation(record, details);
      }
    });

    contents.on("login", (event, _details, _authInfo, callback) => {
      event.preventDefault();
      callback();
    });

    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) {
        invalidateObservation(record);
        if (!details.isSameDocument) record.documentReady = false;
      }
    });
    contents.on("did-start-loading", () => {
      invalidateObservation(record);
      record.crashed = false;
      record.error = undefined;
      emitState(record);
    });

    const publishSuccessfulNavigation = () => {
      invalidateObservation(record);
      record.crashed = false;
      record.error = undefined;
      emitState(record);
    };
    contents.on("did-navigate", publishSuccessfulNavigation);
    contents.on("did-navigate-in-page", publishSuccessfulNavigation);
    contents.on("dom-ready", () => { record.documentReady = true; });
    contents.on("did-stop-loading", () => emitState(record));
    contents.on("page-title-updated", () => emitState(record));

    contents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
        if (!isMainFrame) return;
        // Chromium ERR_ABORTED is normal for Stop or superseded navigation.
        if (errorCode === -3) { emitState(record); return; }
        const failedUrl = parseBrowserUrl(validatedUrl, getApplicationUrl());
        record.error = {
          code: Number.isFinite(errorCode) ? errorCode : "load-failed",
          ...(failedUrl ? { url: failedUrl } : {}),
          description:
            typeof errorDescription === "string" && errorDescription
              ? errorDescription
              : "Browser page failed to load",
        };
        emitState(record);
      },
    );

    contents.on("render-process-gone", () => {
      invalidateObservation(record);
      record.closeDebugger?.();
      record.crashed = true;
      record.error = {
        code: "renderer-gone",
        description: "Browser renderer stopped",
      };
      emitState(record);
    });

    contents.on("destroyed", () => {
      if (!record.released && !disposed) {
        record.crashed = true;
        record.error = {
          code: "destroyed",
          description: "Browser page was destroyed",
        };
        // Electron may already have cleared view.webContents at this
        // boundary. Do not query any native properties in the terminal event.
        emitState(record, {
          url: null, title: "", loading: false, canGoBack: false,
          canGoForward: false, crashed: true, error: record.error,
        });
      }
      if (records.get(record.lease) === record) {
        // Reject late state events from the terminal native object.
        record.released = true;
        records.delete(record.lease);
        // Unexpected destruction must not leave a dead native child attached.
        try { detach(record); } catch (error) {
          record.parentView = null;
          record.visible = false;
          console.error("[Browser Host] Could not detach destroyed page", error);
        }
      }
    });
  };

  const requireRecord = (lease) => {
    if (
      disposed ||
      typeof lease !== "string" ||
      lease.length < 16 ||
      lease.length > 160
    ) {
      throw new Error("Invalid browser lease");
    }
    const record = records.get(lease);
    if (!record || record.released || record.view.webContents.isDestroyed()) {
      throw new Error("Invalid browser lease");
    }
    return record;
  };

  const assertVerifiedOwner = verifiedOwner => {
    if (typeof verifiedOwner !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(verifiedOwner)) {
      throw new Error("Verified local Mira account required");
    }
  };

  const plugins = pluginRoot && require("./browser-plugins.cjs").createPluginHost({
    root: pluginRoot,
    resolveLease: requireRecord,
    allowedUrl: url => parseBrowserUrl(url, getApplicationUrl()),
  });

  // Only trusted browser chrome may review or change plugins. Bind async probes
  // to the observed document and the controller that initiated the change.
  const pluginRequest = async (lease, site, request) => {
    const record = requireRecord(lease);
    const revision = record.navigationRevision;
    const control = controlRevision;
    const assertCurrent = () => {
      const { url, error, crashed } = browserState(requireRecord(lease));
      const approved = parseBrowserUrl(url, getApplicationUrl());
      if (request.kind !== "list" && (control !== controlRevision ||
          [...records.values()].some(tab => tab.control !== "human"))) throw new Error("CONTROL_REQUIRED");
      if (!approved || new URL(approved).origin !== site || error || crashed ||
          revision !== record.navigationRevision || !record.documentReady) throw new Error("PAGE_CHANGED");
    };
    assertCurrent();
    if (!plugins) throw new Error("PLUGIN_UNAVAILABLE");
    if (request.kind === "list") return plugins.list(lease);
    if (request.kind === "preview") {
      const review = request.builtin
        ? plugins.preview(plugins.outline([site]), "builtin")
        : plugins.preview(request.pkg);
      const current = plugins.list(lease).plugins.find(item => item.id === review.pkg.id);
      if (current && current.version >= review.pkg.version) throw new Error("INVALID_VERSION");
      return review;
    }
    if (request.kind !== "change") throw new Error("INVALID_ACTION");
    const command = request.command;
    if (command.action === "grant" && command.site !== site) throw new Error("PAGE_CHANGED");
    return plugins.change(lease, command, assertCurrent);
  };

  const acquire = (verifiedOwner) => {
    if (disposed) throw new Error("Browser host is disposed");
    if (clearing) throw new Error("Browser profile is being cleared");
    assertVerifiedOwner(verifiedOwner);
    if (activeOwner !== null && activeOwner !== verifiedOwner) releaseAll();
    const { partition } = profileFor(verifiedOwner);
    activeOwner = verifiedOwner;

    let lease;
    do {
      lease = `mira-browser:${randomUUID()}`;
    } while (records.has(lease));

    const view = new WebContentsView({
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        experimentalFeatures: false,
        webviewTag: false,
      },
    });
    const record = {
      lease,
      view,
      crashed: false,
      released: false,
      navigationRevision: 0,
      documentReady: false,
      closeDebugger: null,
      pointerShield: null,
      snapshot: null,
      interacting: false,
      control: "human",
      controlRevision: 0,
      actionDone: null,
      actionPopups: null,
      nativeMutation: null,
      error: undefined,
      parentView: null,
      visible: false,
      bounds: null,
    };
    records.set(lease, record);
    installWebContentsPolicy(record);
    plugins?.attach(lease, verifiedOwner, view.webContents);

    return {
      lease,
      profileId: DESKTOP_BROWSER_PROFILE_ID,
      state: browserState(record),
    };
  };

  const detach = (record) => {
    if (record.parentView) {
      removePointerShield(record);
      record.parentView.removeChildView(record.view);
      record.parentView = null;
    }
    record.visible = false;
  };

  const release = (lease) => {
    const record = requireRecord(lease);
    record.released = true;
    records.delete(lease);

    let detachError;
    try {
      try { record.closeDebugger?.(); } finally { detach(record); }
    } catch (error) {
      detachError = error;
      record.parentView = null;
      record.visible = false;
    } finally {
      if (!record.view.webContents.isDestroyed()) {
        record.view.webContents.close({ waitForBeforeUnload: false });
      }
    }

    if (detachError) throw detachError;
    return true;
  };

  const startNavigation = (lease, url) => {
    const record = requireRecord(lease);
    const approved = parseBrowserUrl(url, getApplicationUrl());
    if (!approved) throw new Error("Browser navigation target is not allowed");

    record.error = undefined;
    record.documentReady = false;
    invalidateObservation(record);
    return record.view.webContents.loadURL(approved);
  };

  const navigate = (lease, url) => {
    if (requireRecord(lease).control !== "human") return false;
    const pending = startNavigation(lease, url);
    if (pending && typeof pending.catch === "function") {
      pending.catch(() => {
        // did-fail-load owns the renderer-facing diagnostic.
      });
    }
    return true;
  };

  const goBack = (lease) => {
    const record = requireRecord(lease);
    if (record.control !== "human") return false;
    const contents = record.view.webContents;
    if (!contents.navigationHistory.canGoBack()) return false;
    invalidateObservation(record);
    contents.navigationHistory.goBack();
    return true;
  };

  const goForward = (lease) => {
    const record = requireRecord(lease);
    if (record.control !== "human") return false;
    const contents = record.view.webContents;
    if (!contents.navigationHistory.canGoForward()) return false;
    invalidateObservation(record);
    contents.navigationHistory.goForward();
    return true;
  };

  const reload = (lease) => {
    const record = requireRecord(lease);
    if (record.control !== "human") return false;
    const contents = record.view.webContents;
    if (!contents.getURL() || contents.getURL() === "about:blank") return false;
    invalidateObservation(record);
    contents.reload();
    return true;
  };

  const stop = (lease) => {
    const record = requireRecord(lease);
    if (record.control !== "human") return false;
    const contents = record.view.webContents;
    if (!contents.isLoading()) return false;
    contents.stop();
    return true;
  };

  const present = (lease, bounds, parentView) => {
    const record = requireRecord(lease);
    const normalized = normalizeBrowserBounds(bounds);
    if (!normalized) throw new Error("Invalid browser presentation bounds");
    if (!parentView || typeof parentView.addChildView !== "function") {
      throw new Error("Browser presentation parent is unavailable");
    }

    if (record.parentView && record.parentView !== parentView) {
      removePointerShield(record);
      record.parentView.removeChildView(record.view);
      record.parentView = null;
    }

    if (record.parentView !== parentView) {
      parentView.addChildView(record.view);
      record.parentView = parentView;
    } else if (!record.visible) {
      // Re-adding an existing child moves it to the top, which is the desired
      // ordering when a hidden native surface becomes active again.
      parentView.addChildView(record.view);
    }

    record.view.setBounds(normalized);
    record.bounds = normalized;
    record.visible = true;
    try {
      syncPointerShield(record);
      record.view.setVisible(true);
    } catch (error) {
      record.view.setVisible(false);
      record.visible = false;
      removePointerShield(record);
      throw error;
    }
    return true;
  };

  // Give a never-presented background tab a bounded layout viewport without
  // ever making it visible. User presentation still owns foreground bounds.
  const prepareBackground = (lease,parentView) => {
    const record = requireRecord(lease);
    if (record.bounds || record.visible) return;
    // Chromium does not propagate an initial size to an already-hidden View.
    // Set geometry while detached, then hide before mounting it in the window.
    const bounds = {x:0,y:0,width:1024,height:768};
    record.view.setBounds(bounds);
    record.view.setVisible(false);
    parentView.addChildView(record.view);
    record.parentView = parentView;
    record.bounds = bounds;
  };

  const hide = (lease) => {
    const record = requireRecord(lease);
    record.view.setVisible(false);
    record.visible = false;
    removePointerShield(record);
    return true;
  };

  const getState = (lease) => browserState(requireRecord(lease));

  // A cancellation/deadline on the caller does not cancel Chromium's raw
  // dispatch. Keep its settlement separately until the native operation ends.
  const trackMutation = (record,pending) => {
    const settled = Promise.resolve(pending).then(()=>{},()=>{});
    record.nativeMutation = settled;
    void settled.then(()=>{if(record.nativeMutation===settled)record.nativeMutation=null;});
  };

  const setControl = async (lease,next) => {
    if (next !== "ai" && next !== "human") throw new Error("Invalid browser controller");
    const record = requireRecord(lease);
    if (record.control === next) return true;
    if (record.control === "handoff") return false;
    record.controlRevision = ++controlRevision;
    invalidateObservation(record);
    if (next === "ai") {
      record.control = "ai";
      try { syncPointerShield(record); }
      catch (error) {
        record.control = "human";
        removePointerShield(record);
        emitState(record);
        throw error;
      }
      emitState(record);
      return true;
    }
    // Close the AI gate synchronously, before waiting on any old dispatch.
    record.control = "handoff";
    // Read transactions may be revoked immediately; input must drain first.
    if (!record.interacting) record.closeDebugger?.();
    emitState(record);
    const drain = async () => {
      await record.actionDone;
      await record.nativeMutation;
      if (!records.has(lease) || records.get(lease)!==record || record.released ||
          record.view.webContents.isDestroyed()) return false;
      removePointerShield(record);
      record.control = "human";
      emitState(record);
      return true;
    };
    // Keep the gate closed if Chromium stalls. A late settlement may finish
    // handoff; closing the Tab remains available. Never report it as Human
    // merely because a bounded IPC waiter timed out.
    return withObservationDeadline(drain()).catch(()=>false);
  };

  // Main-only Observe seam. The caller must already have a validated lease;
  // no page content or native object is exposed through the renderer bridge.
  const beginObservation = (lease) => {
    const record = requireRecord(lease);
    const contents = record.view.webContents;
    const url = parseBrowserUrl(contents.getURL(), getApplicationUrl());
    if (record.control !== "ai") throw new Error("Browser is under human control");
    if (!url || record.crashed || record.error || record.interacting || (!record.documentReady && (contents.isLoading() || record.nativeMutation))) {
      throw new Error("Browser page is not ready for observation");
    }
    return { record, contents, url, revision: record.navigationRevision };
  };

  // A click receipt can precede DOM readiness. Wait only for an actual
  // main-document transition on the same live occurrence, before binding
  // the observation identity. Never retry an input action or a stale read.
  const prepareObservation = async (lease, {signal} = {}) => {
    const record = requireRecord(lease);
    const contents = record.view.webContents;
    const controllerRevision = record.controlRevision;
    const pendingDocument = () => !record.documentReady && contents.isLoading();
    const assertAuthority = () => {
      if (signal?.aborted || records.get(lease) !== record || record.released ||
          contents.isDestroyed() || record.control !== "ai" ||
          record.controlRevision !== controllerRevision || record.crashed || record.error ||
          record.interacting) throw new Error("Browser observation target or authority changed");
    };
    assertAuthority();
    if (pendingDocument()) {
      const events = ["dom-ready","did-stop-loading","did-fail-load","destroyed","render-process-gone"];
      let onChange;
      const ready = new Promise((resolve,reject) => {
        onChange = () => {
          try { assertAuthority(); if (!pendingDocument()) resolve(); }
          catch (error) { reject(error); }
        };
        for (const event of events) contents.on(event,onChange);
        onChange();
      });
      try { await withObservationDeadline(ready,signal); }
      finally { for (const event of events) contents.removeListener(event,onChange); }
    }
    assertAuthority();
    const observed = beginObservation(lease);
    return {revision:observed.revision,url:observed.url,snapshotId:record.snapshot?.id??null};
  };

  const assertObservationCurrent = (lease, observed, signal) => {
    if (signal?.aborted) throw new Error("Browser observation cancelled");
    const current = requireRecord(lease);
    if (current !== observed.record ||
        current.control !== "ai" || current.navigationRevision !== observed.revision ||
        current.crashed || current.error || (!current.documentReady && (observed.contents.isLoading() || current.nativeMutation)) ||
        observed.contents.getURL() !== observed.url) {
      throw new Error("Browser observation target changed");
    }
  };

  const observe = async (lease, mode, { signal } = {}) => {
    if (!["page", "snapshot", "screenshot"].includes(mode)) throw new Error("Unknown browser observation mode");
    if (signal?.aborted) throw new Error("Browser observation cancelled");
    const observed = beginObservation(lease);
    const { record, contents, url } = observed;
    try {
      const payload = mode === "screenshot"
        ? await captureContents(record, signal)
        : mode === "snapshot" ? await snapshotContents(record,signal)
        : await observePageSelection(contents, signal);
      assertObservationCurrent(lease, observed, signal);
      if (mode === "snapshot") {
        const {refs,...snapshot} = payload;
        record.snapshot = {id:snapshot.snapshotId,refs};
        return {url,title:contents.getTitle().slice(0,512),...snapshot};
      }
      return { url, title: contents.getTitle().slice(0, 512), ...payload };
    } catch (error) {
      assertObservationCurrent(lease, observed, signal);
      return {outcome:"rejected",reason:"native_observation_failed",detail:String(error?.message ?? error).slice(0,300)};
    }
  };

  // Native input stays tracked until Chromium settles, not merely until an
  // IPC caller times out. Handoff holds the physical input shield meanwhile.
  const interactElement = async (lease,record,action,signal) => {
    const snapshot = record.snapshot;
    const target = "ref" in action ? snapshot?.refs.get(action.ref) : undefined;
    if ("ref" in action && !target)
      return {outcome:"rejected",reason:"stale_snapshot"};
    const contents = record.view.webContents;
    if (!pointerIsolated(record) || record.closeDebugger ||
        !parseBrowserUrl(contents.getURL(),getApplicationUrl()) || record.error ||
        (!record.documentReady && (record.nativeMutation || contents.isLoading())))
      return {outcome:"rejected",reason:"target_busy_or_unavailable"};
    record.interacting = true;
    invalidateObservation(record);
    const revision = record.navigationRevision;
    const controller = new AbortController();
    let dispatched = false;
    const valid = () => records.get(lease) === record && !record.released && !record.crashed &&
      !contents.isDestroyed() && pointerIsolated(record);
    const assertCurrent = () => {
      if (!valid() || record.control !== "ai" || record.navigationRevision !== revision || signal?.aborted || controller.signal.aborted)
        throw new Error("Native action target or authority changed");
    };
    const url = contents.getURL();
    const documentFrame = contents.mainFrame;
    const canFinishClick = () => valid() && contents.getURL() === url &&
      contents.mainFrame === documentFrame && (record.navigationRevision === revision ||
        record.control === "handoff" && record.navigationRevision === revision+1);
    const popups=[];
    const pending = nativeAction(record,action,target,assertCurrent,()=>{
      dispatched=true;
      record.actionPopups=popups;
    },canFinishClick);
    const drain = pending.then(()=>{},()=>{}).finally(()=>{
      record.interacting=false;
      record.actionPopups=null;
      if(record.actionDone===drain)record.actionDone=null;
    });
    record.actionDone = drain;
    try {
      const result = await withObservationDeadline(pending,signal);
      await drain;
      if (record.control !== "ai" || !valid())
        return {outcome:dispatched?"uncertain":"rejected",reason:"control_changed",control:record.control};
      if (result.outcome !== "dispatched") return result;
      return {...result,action:action.kind,url:parseBrowserUrl(contents.getURL(),getApplicationUrl()),
        title:contents.getTitle().slice(0,512),observeAgain:true,...(popups.length?{popupRequests:popups}: {})};
    } catch(error) {
      controller.abort();
      return {outcome:dispatched?"uncertain":"rejected",
        reason:dispatched?"action_may_have_taken_effect_observe_before_retry":"native_action_cancelled",
        detail:String(error?.message??error).slice(0,300)};
    }
  };

  // One mutation per lease at a time.
  const interact = async (lease, action, {signal} = {}) => {
    if (!validBrowserAction(action)) throw new Error("Invalid browser action");
    const record = requireRecord(lease);
    const contents = record.view.webContents;
    if (record.control !== "ai") return {outcome:"rejected",reason:"human_control",control:record.control};
    if (signal?.aborted || record.interacting || record.crashed || record.closeDebugger) {
      return {outcome:"rejected",reason:"target_busy_or_unavailable"};
    }
    if (action.kind === "plugin") {
      if (!plugins || !record.documentReady) return { outcome: "rejected", reason: "plugin_page_unavailable" };
      const revision = record.navigationRevision;
      const site = new URL(beginObservation(lease).url).origin;
      try {
        const result = await plugins.author(lease, site, action, () => {
          if (signal?.aborted || record.released || record.control !== "ai" ||
              revision !== record.navigationRevision) throw new Error("PAGE_CHANGED");
        });
        return { outcome: "dispatched", ...result };
      } catch (err) {
        // A renderer or script exception may contain private page data.
        const reason = ["INVALID_SITE","INVALID_PACKAGE","INVALID_SOURCE","INVALID_VERSION","STALE_OPERATION",
          "PAGE_CHANGED","ID_UNAVAILABLE","NO_PROPOSAL","PENDING_REVIEW","PLUGIN_EXECUTION_FAILED"].includes(err.message)
          ? err.message : "PLUGIN_TEST_FAILED";
        return { outcome: "rejected", reason };
      }
    }
    if (action.kind !== "navigate") return interactElement(lease,record,action,signal);
    // An explicit new navigation supersedes an old load in Chromium. Do not
    // wait for unrelated resources after DOM readiness.
    if (!record.documentReady && record.nativeMutation) return {outcome:"rejected",reason:"target_busy_or_unavailable"};
    const requestedUrl=parseBrowserUrl(action.url,getApplicationUrl());
    if (!requestedUrl) return {outcome:"rejected",reason:"navigation_blocked"};
    record.interacting = true;
    let finishAction;
    record.actionDone = new Promise(resolve=>{finishAction=resolve;});
    invalidateObservation(record);
    try {
      if (signal?.aborted) return {outcome:"rejected",reason:"cancelled_before_dispatch"};
      // loadURL settles at full load. DOM readiness is enough to read;
      // keep tracking the raw native navigation for safe handoff.
      let ready, started = false;
      const domReady = new Promise(resolve => {ready = resolve;});
      const onStart = details => {
        if(details.isMainFrame && !details.isSameDocument &&
           parseBrowserUrl(details.url,getApplicationUrl())===requestedUrl)started=true;
      };
      contents.on("did-start-navigation",onStart);
      contents.once("dom-ready",ready);
      try {
        const pending = startNavigation(lease,action.url);
        trackMutation(record,pending);
        try {
          await withObservationDeadline(Promise.race([pending,domReady]),signal);
        } catch(error) {
          // A native start is a dispatch receipt, not a completed page load.
          // Ordinary slow navigation must not manufacture uncertain effects.
          if(error?.message!=="Browser observation timed out" || !started ||
             signal?.aborted || records.get(lease)!==record || record.control!=="ai" ||
             record.crashed || record.error || !contents.isLoading())throw error;
          return {outcome:"dispatched",action:"navigate",requestedUrl,
            url:parseBrowserUrl(contents.getURL(),getApplicationUrl()),title:contents.getTitle().slice(0,512),
            loading:true,documentReady:record.documentReady,observeAgain:true};
        }
      } finally {
        contents.removeListener("dom-ready",ready);
        contents.removeListener("did-start-navigation",onStart);
      }
      const result = {outcome:"dispatched"};
      if (record.control !== "ai") return {outcome:"uncertain",reason:"handoff_after_dispatch",control:record.control};
      if (signal?.aborted || requireRecord(lease) !== record || record.crashed || record.error || (!record.documentReady && contents.isLoading())) {
        return {outcome:"uncertain",reason:"action_dispatched_target_not_ready"};
      }
      const url = parseBrowserUrl(contents.getURL(),getApplicationUrl());
      if (!url) return {outcome:"uncertain",reason:"action_dispatched_target_not_ready"};
      return {...result,action:action.kind,url,title:contents.getTitle().slice(0,512),loading:contents.isLoading(),observeAgain:true};
    } catch (error) {
      // IPC cancellation cannot undo a previously dispatched DOM/network
      // mutation. Never advertise failure as proof that no effect occurred.
      return {outcome:"uncertain",reason:"action_may_have_taken_effect_observe_before_retry",detail:String(error?.message ?? error).slice(0,300)};
    } finally { record.interacting = false; record.actionDone = null; finishAction(); }
  };

  const releaseAll = () => {
    // Invalidate pending identity verification as well as already-live pages.
    scopeRevision += 1;
    activeOwner = null;
    for (const lease of [...records.keys()]) {
      try {
        release(lease);
      } catch {
        // A concurrently destroyed WebContents is already terminal.
      }
    }
  };

  const maintenanceProfile = owner => {
    assertVerifiedOwner(owner);
    if (disposed || clearing || (activeOwner !== null && activeOwner !== owner)) throw new Error("Browser profile unavailable");
    return profileFor(owner);
  };

  // Backend owns persisted configuration. Main applies it to the verified
  // account partition before issuing any live lease. No silent direct fallback.
  const applyProxy = async (owner, proxy) => {
    assertVerifiedOwner(owner);
    if (disposed) throw new Error("Browser host is disposed");
    const config = browserProxyConfig(proxy);
    const key = JSON.stringify(config);
    const profile = profileFor(owner);
    while (profile.proxyPending) await profile.proxyPending;
    if (profile.appliedProxy === key) return;
    if (activeOwner === owner && records.size) throw new Error("Close all browser tabs before changing proxy");
    profile.appliedProxy = undefined;
    const pending = (async () => {
      await profile.nativeSession.setProxy(config);
      await profile.nativeSession.closeAllConnections();
      profile.appliedProxy = key;
    })();
    profile.proxyPending = pending;
    try { await pending; }
    finally { if (profile.proxyPending === pending) profile.proxyPending = null; }
  };

  const ensureProxy = async (owner, proxy) => {
    if (clearing) throw new Error("Browser profile is being cleared");
    await applyProxy(owner, proxy);
  };

  const updateProxy = async (owner, proxy, persist) => {
    maintenanceProfile(owner);
    browserProxyConfig(proxy);
    if (records.size) throw new Error("Close all browser tabs before changing proxy");
    clearing = true;
    scopeRevision += 1;
    try {
      const saved = await persist(proxy);
      if (saved.profileId !== owner) throw new Error("Browser account changed");
      await applyProxy(owner, saved.proxy);
      return saved.proxy;
    } finally { clearing = false; }
  };

  const clearOwnerProfile = async owner => {
    const profile = maintenanceProfile(owner);
    clearing = true;
    try {
      releaseAll();
      await profile.nativeSession.closeAllConnections();
      await profile.nativeSession.clearData();
      await profile.nativeSession.clearAuthCache();
      profile.nativeSession.flushStorageData();
    } finally {
      clearing = false;
    }
  };

  const clearProfile = async lease => {
    requireRecord(lease);
    return clearOwnerProfile(activeOwner);
  };

  const clearOwnerCache = async owner => {
    const profile = maintenanceProfile(owner);
    await profile.nativeSession.clearCache();
  };

  const dispose = () => {
    if (disposed) return;
    releaseAll();
    disposed = true;
    for (const profile of profiles.values()) profile.cleanup();
    profiles.clear();
  };

  return {
    acquire,
    pluginRequest,
    release,
    navigate,
    goBack,
    goForward,
    reload,
    stop,
    present,
    hide,
    getState,
    setControl,
    getControlRevision:()=>controlRevision,
    observe,
    prepareObservation,
    interact,
    prepareBackground,
    canNavigate: url => Boolean(parseBrowserUrl(url,getApplicationUrl())),
    getObservationIdentity(lease) {
      const { record,revision,url } = beginObservation(lease);
      return {revision,url,snapshotId:record.snapshot?.id??null};
    },
    async isCurrentElementRef(lease,ref) {
      const observed=beginObservation(lease);
      const snapshot=observed.record.snapshot;
      const current=await isCurrentNativeElement(observed.record,snapshot?.refs.get(ref));
      assertObservationCurrent(lease,observed);
      return current && observed.record.snapshot===snapshot;
    },
    releaseAll,
    clearProfile,
    clearOwnerProfile,
    clearOwnerCache,
    ensureProxy,
    updateProxy,
    hasLiveTabs: () => records.size > 0,
    getScopeRevision: () => scopeRevision,
    getActiveOwner: () => activeOwner,
    hasLease: (lease) => records.has(lease),
    dispose,
    // Main-only integration seam for P3.3. Never expose the View via preload.
    resolveView(lease) {
      return requireRecord(lease).view;
    },
  };
}

function attachDesktopBrowserIpc({ ipcMain, host, getMainWindow, readSettings, persistSettings, confirmClearProfile, reportClearFailure }) {
  const authenticate = (event) => {
    const mainWindow = getMainWindow();
    if (
      !mainWindow ||
      (typeof mainWindow.isDestroyed === "function" && mainWindow.isDestroyed()) ||
      event.sender !== mainWindow.webContents
    ) {
      throw new Error(
        "Desktop Browser IPC is only available to Mira's main window",
      );
    }
    return mainWindow;
  };

  const verifiedSettings = async (event, token) => {
    authenticate(event);
    const revision = host.getScopeRevision();
    const settings = await readSettings(token);
    authenticate(event);
    if (revision !== host.getScopeRevision()) throw new Error("Browser account changed");
    return { ...settings, revision };
  };
  const assertCurrentAccount = (event, settings) => {
    authenticate(event);
    if (settings.revision !== host.getScopeRevision() ||
        (host.getActiveOwner() !== null && host.getActiveOwner() !== settings.profileId)) throw new Error("Browser account changed");
  };
  const handlers = [
    [
      DESKTOP_BROWSER_CHANNELS.readSettings,
      async (event, token) => {
        const settings = await verifiedSettings(event, token);
        assertCurrentAccount(event, settings);
        return { proxy: settings.proxy, hasLiveTabs: host.hasLiveTabs() };
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.updateProxy,
      async (event, token, proxy) => {
        const settings = await verifiedSettings(event, token);
        assertCurrentAccount(event, settings);
        const saved = await host.updateProxy(settings.profileId, proxy, next => persistSettings(token, next));
        return { proxy: saved, hasLiveTabs: host.hasLiveTabs() };
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.clearAccountProfile,
      async (event, token) => {
        const settings = await verifiedSettings(event, token);
        assertCurrentAccount(event, settings);
        const window = authenticate(event);
        if (!await confirmClearProfile(window)) return "cancelled";
        assertCurrentAccount(event, settings);
        try {
          await host.clearOwnerProfile(settings.profileId);
          return "cleared";
        } catch {
          await reportClearFailure(window);
          return "failed";
        }
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.clearAccountCache,
      async (event, token) => {
        const settings = await verifiedSettings(event, token);
        assertCurrentAccount(event, settings);
        await host.clearOwnerCache(settings.profileId);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.acquire,
      async (event, token) => {
        const settings = await verifiedSettings(event, token);
        await host.ensureProxy(settings.profileId, settings.proxy);
        authenticate(event);
        if (settings.revision !== host.getScopeRevision()) throw new Error("Browser account changed");
        return host.acquire(settings.profileId);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.revoke,
      (event) => {
        authenticate(event);
        host.releaseAll();
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.clearProfile,
      async (event, lease) => {
        const window = authenticate(event);
        host.getState(lease);
        const revision = host.getScopeRevision();
        if (!await confirmClearProfile(window)) return false;
        authenticate(event);
        if (revision !== host.getScopeRevision()) return false;
        host.getState(lease);
        try {
          await host.clearProfile(lease);
        } catch {
          // The confirmed operation already invalidated all pages. Tell the
          // user explicitly that storage deletion may have failed.
          await reportClearFailure(window);
        }
        return true;
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.release,
      (event, lease) => {
        authenticate(event);
        // Logout / profile clear can revoke a lease before its renderer
        // occurrence finishes disposal. Release is idempotent at this boundary.
        if (!host.hasLease(lease)) return false;
        return host.release(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.navigate,
      (event, lease, url) => {
        authenticate(event);
        return host.navigate(lease, url);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.back,
      (event, lease) => {
        authenticate(event);
        return host.goBack(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.forward,
      (event, lease) => {
        authenticate(event);
        return host.goForward(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.reload,
      (event, lease) => {
        authenticate(event);
        return host.reload(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.stop,
      (event, lease) => {
        authenticate(event);
        return host.stop(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.present,
      (event, lease, bounds) => {
        const mainWindow = authenticate(event);
        return host.present(lease, bounds, mainWindow.contentView);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.hide,
      (event, lease) => {
        authenticate(event);
        return host.hide(lease);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.plugins,
      (event, lease, site, request) => {
        const window = authenticate(event);
        if (!event.senderFrame || event.senderFrame !== window.webContents.mainFrame) throw new Error("Invalid browser frame");
        return host.pluginRequest(lease, site, request);
      },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.setControl,
      (event,lease,next) => { authenticate(event); return host.setControl(lease,next); },
    ],
    [
      DESKTOP_BROWSER_CHANNELS.getState,
      (event, lease) => {
        authenticate(event);
        return host.getState(lease);
      },
    ],
  ];

  for (const [channel, handler] of handlers) {
    ipcMain.handle(channel, handler);
  }

  return {
    dispose() {
      for (const [channel] of handlers) {
        ipcMain.removeHandler(channel);
      }
    },
  };
}

module.exports = {
  DESKTOP_BROWSER_CHANNELS,
  DESKTOP_BROWSER_PROFILE_ID,
  MAX_BROWSER_URL_LENGTH,
  attachDesktopBrowserIpc,
  createDesktopBrowserHost,
  parseBrowserUrl,
  validBrowserAction,
};
