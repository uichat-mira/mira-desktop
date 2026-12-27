"use strict";

const { randomUUID } = require("node:crypto");
const { supportsServices, selectServices, readCredential, digest } = require("./application-services-v1.cjs");

const CHANNEL = "mira:application-services:v1";
const CATALOG_TTL = 300000;

async function readBrand(fetcher, origin, appId) {
  const response = await fetcher(origin + "/v1/application-brand/" + encodeURIComponent(appId), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(5000),
  });
  const type = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !["image/png", "image/jpeg", "image/webp"].includes(type)) return null;
  let size = 0;
  const parts = [];
  for await (const part of response.body) {
    size += part.length;
    if (size > 256 * 1024) return null;
    parts.push(part);
  }
  return size ? "data:" + type + ";base64," + Buffer.concat(parts).toString("base64") : null;
}

function createCloudServices({ request, save, notify, fetcher, origin }) {
  let session = null;
  let backend = null;
  let capability = null;
  let catalog = null;
  let phase = "hidden";
  let validUntil = 0;
  let timer;
  let pending;
  const jobs = new Map();
  const icons = new Map();
  let preferences = new Map();

  function status() {
    const apps = [];
    for (const app of catalog?.apps.values() ?? []) {
      const services = app.keys.map(key => {
        const { serviceId, name, scopes } = catalog.services.get(key);
        const job = jobs.get(key);
        return { key, serviceId, name, scopes, enabled: preferences.has(key), allowAgent: preferences.get(key) === true,
          state: job?.state ?? "idle", tools: job?.tools ?? [] };
      });
      apps.push({ appId: app.appId, name: app.appName, origin: app.origin, iconKey: app.icon ? digest([app.icon]) : null, services });
    }
    return { phase, apps, conflicts: catalog?.conflicts ?? 0 };
  }

  function send(payload) {
    if (!backend?.connected) return false;
    try {
      backend.send({ channel: CHANNEL, ...payload });
      return true;
    } catch {
      return false;
    }
  }

  function retire(key) {
    const job = jobs.get(key);
    if (!job) return;
    jobs.delete(key);
    clearTimeout(job.timer);
    if (job.deadline) send({ type: "retire", id: job.id });
  }

  function clear() {
    clearTimeout(timer);
    for (const key of jobs.keys()) retire(key);
    pending = null;
    icons.clear();
    catalog = null;
    validUntil = 0;
    phase = "hidden";
    notify();
  }

  function setSession(next) {
    if (session?.sessionToken === next?.sessionToken && session?.localOwnerUserId === next?.localOwnerUserId) return;
    clear();
    session = next;
    preferences = new Map(next?.enabledServices ?? []);
    if (session && capability) void refresh();
  }

  function persist(next) {
    save([...next]);
    preferences = next;
  }

  function onFocus() {
    if (Date.now() >= validUntil) void refresh();
  }

  function pause() {
    clearTimeout(timer);
    for (const key of jobs.keys()) retire(key);
    phase = "unavailable";
    validUntil = 0;
    notify();
  }

  function refresh() {
    if (pending) return pending;
    if (!session || !capability) return Promise.resolve();
    phase = "loading";
    notify();
    const operation = request("/v1/application-services", "GET").then(payload => {
      if (operation !== pending) return;
      const owner = [session.localOwnerUserId, session.account.id, session.deviceId];
      const next = selectServices(payload, capability, "desktop", owner);
      const kept = new Map([...preferences].filter(([key]) => next.services.has(key)));
      if (kept.size !== preferences.size) persist(kept);
      for (const key of jobs.keys()) if (!kept.has(key)) retire(key);
      for (const [id, app] of catalog?.apps ?? []) {
        if (app.icon !== next.apps.get(id)?.icon) icons.delete(id);
      }
      catalog = next;
      phase = "ready";
      validUntil = Date.now() + CATALOG_TTL;
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Do not keep polling inactive accounts. The next foreground event
        // refreshes them, and change() never enables an expired grant.
        if (preferences.size) void refresh();
      }, CATALOG_TTL);
      timer.unref();
      for (const key of preferences.keys()) {
        const job = jobs.get(key);
        if (job?.deadline && job.deadline <= Date.now()) retire(key);
        if (!jobs.has(key)) enqueue(key);
      }
      notify();
    }).catch(() => {
      if (operation === pending) pause();
    }).finally(() => {
      if (operation === pending) pending = null;
    });
    pending = operation;
    return operation;
  }

  async function brand(appId) {
    const app = catalog?.apps.get(appId);
    if (!app?.icon) return null;
    if (!icons.has(appId)) icons.set(appId, readBrand(fetcher, origin, appId).catch(() => null));
    const image = await icons.get(appId);
    return catalog?.apps.get(appId) === app ? image : null;
  }

  function change(key, action) {
    if (!catalog?.services.has(key)) throw new Error("该服务授权已变化，请刷新");
    if (action !== "disable" && (phase !== "ready" || validUntil <= Date.now())) {
      throw new Error("请先刷新授权目录");
    }
    const next = new Map(preferences);
    if (action === "disable") next.delete(key);
    else if (action === "enable" && !next.has(key)) next.set(key, false);
    else if ((action === "allow" || action === "deny") && next.has(key)) next.set(key, action === "allow");
    else if (action === "retry" && next.has(key)) {
      if (jobs.get(key)?.state === "failed") {
        retire(key);
        enqueue(key);
        notify();
      }
      return;
    } else throw new Error("无效的云服务操作");
    persist(next);
    if (action === "disable") {
      retire(key);
      pump();
    }
    if (action === "enable") enqueue(key);
    const job = jobs.get(key);
    if (job?.deadline && (action === "allow" || action === "deny")) {
      send({ type: "permission", id: job.id, allowAgent: action === "allow" });
    }
    notify();
  }

  function enqueue(key) {
    jobs.set(key, { id: randomUUID(), key, state: "queued" });
    pump();
  }

  function pump() {
    let count = [...jobs.values()].filter(job => job.state === "discovering").length;
    for (const job of jobs.values()) {
      if (count >= 2) break;
      if (job.state !== "queued") continue;
      job.state = "discovering";
      count++;
      void start(job);
    }
  }

  function fail(job) {
    if (jobs.get(job.key) !== job) return;
    retire(job.key);
    jobs.set(job.key, { key: job.key, id: job.id, state: "failed" });
    pump();
    notify();
  }

  // Rotate the credential in place. Refreshing the directory must neither
  // postpone renewal nor replace the identity of a still authorized service.
  function scheduleRenewal(job) {
    const remaining = job.deadline - Date.now();
    job.timer = setTimeout(async () => {
      await refresh();
      if (jobs.get(job.key) !== job) return;
      if (Date.parse(session.expiresAt) <= job.deadline) {
        job.timer = setTimeout(() => pause(), job.deadline - Date.now());
        job.timer.unref();
        return;
      }
      await start(job);
    }, Math.max(0, remaining - Math.min(30000, remaining / 4)));
    job.timer.unref();
  }

  async function start(job) {
    const { key } = job;
    const service = catalog.services.get(key);
    const { appId, serviceId, resource, revision, endpoint } = service;
    try {
      const reply = await request("/v1/application-services/" + encodeURIComponent(appId) + "/" +
        encodeURIComponent(serviceId) + "/credential", "POST", { resource, expectedRevision: revision });
      if (jobs.get(key) !== job) return;
      const { token, expiresAt } = readCredential(reply, service, session);
      const previous = job.deadline;
      job.deadline = Math.min(expiresAt, Date.parse(session.expiresAt));
      if (previous) {
        if (previous <= Date.now()) {
          retire(key);
          enqueue(key);
          return;
        }
        if (job.deadline <= previous || !send({ type: "renew", id: job.id, binding: key,
          token, expiresAt: job.deadline })) return fail(job);
        scheduleRenewal(job);
        return;
      }
      const ownerId = session.localOwnerUserId;
      if (job.deadline <= Date.now() || !send({ type: "discover", id: job.id, ownerId, binding: key,
        label: service.appName + " · " + service.name, scopes: service.scopes,
        allowAgent: preferences.get(key) === true, endpoint, token, expiresAt: job.deadline })) return fail(job);
      job.timer = setTimeout(() => fail(job), Math.min(job.deadline - Date.now(), 30000));
      job.timer.unref();
    } catch (error) {
      if (jobs.get(key) !== job) return;
      if (error.status === 409 || error.status === 404) {
        retire(key);
        const next = new Map(preferences);
        next.delete(key);
        try { persist(next); } catch { pause(); return; }
        // Remove this stale revision before a new catalog is allowed to replace it.
        catalog.services.delete(key);
        const app = catalog.apps.get(appId);
        app.keys = app.keys.filter(k => k !== key);
        if (!app.keys.length) catalog.apps.delete(appId);
        pending = null;
        void refresh();
        pump();
      } else fail(job);
    }
  }

  function onMessage(message) {
    if (message?.channel !== CHANNEL) return;
    if (message.type === "ready") {
      if (capability || !supportsServices(message.capability)) return;
      capability = message.capability;
      if (session) void refresh();
      return;
    }
    const job = [...jobs.values()].find(item => item.id === message.id);
    if (message.type === "check" && typeof message.requestId === "string") {
      const current = () => job?.state === "ready" && jobs.get(job.key) === job &&
        preferences.get(job.key) === true && job.deadline > Date.now();
      if (!current()) return;
      void refresh().then(() => {
        if (current() && phase === "ready") send({ type: "confirmed", id: job.id, requestId: message.requestId });
      });
      return;
    }
    if (job?.state === "ready" && message.type === "expired") {
      retire(job.key);
      void refresh();
      return;
    }
    if (!job || job.state !== "discovering" || !job.deadline) return;
    if (message.type !== "tools" || !Array.isArray(message.names) ||
        !message.names.every(n => typeof n === "string" && n.length <= 128) ||
        job.deadline <= Date.now()) return fail(job);
    clearTimeout(job.timer);
    job.tools = message.names;
    job.state = "ready";
    scheduleRenewal(job);
    pump();
    notify();
  }

  function attach(child) {
    if (backend) throw new Error("Cloud services already attached");
    backend = child;
    child.on("message", onMessage);
    function dispose() {
      if (backend !== child) return;
      child.off("message", onMessage);
      child.off("disconnect", dispose);
      clear();
      capability = null;
      backend = null;
    }
    child.once("disconnect", dispose);
    return dispose;
  }

  return { status, refresh, change, brand, setSession, attach, onFocus };
}

module.exports = { createCloudServices, CHANNEL };
