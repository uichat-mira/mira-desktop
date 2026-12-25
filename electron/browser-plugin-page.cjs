"use strict";

const { withObservationDeadline } = require("./browser-observe.cjs");

// Only this fixed adapter enters Chromium. Package code runs in a separate WASM VM.
// No page-to-Main IPC, injected HTML, shared page storage or extension privileges.
function panel({ op, site, id, selector, title, lines, position }) {
  if (location.origin !== site || !window.isSecureContext || window !== top) return null;
  if (!globalThis.miraPanels?.size && op === "paint") {
    globalThis.miraPanels = new Map();
    globalThis.miraPanels.cleanup = () => {
      for (const view of globalThis.miraPanels.values()) view.host.remove();
      globalThis.miraPanels.clear();
    };
    window.addEventListener("pagehide", globalThis.miraPanels.cleanup, { once: true });
  }
  const panels = globalThis.miraPanels ?? new Map();
  const current = panels.get(id);
  if (op === "open") {
    if (!current?.host.isConnected) return false;
    for (const view of panels.values()) {
      view.output.parentElement.open = view === current;
      view.host.style.zIndex = view === current ? "2147483647" : "2147483646";
    }
    return true;
  }
  if (op === "clear") {
    current?.host.remove();
    panels.delete(id);
    if (!panels.size && panels.cleanup) {
      window.removeEventListener("pagehide", panels.cleanup);
      delete globalThis.miraPanels;
    }
    return true;
  }
  if (op === "read") {
    const rows = [];
    let scanned = 0;
    for (const el of document.querySelectorAll(selector)) {
      if (++scanned > 500) break;
      if (el.closest("input,textarea,select,script,style,template,[contenteditable],[hidden],[aria-hidden=true]") ||
          el.querySelector("input,textarea,select,[contenteditable]") || !el.getClientRects().length) continue;
      const text = el.innerText?.trim().slice(0, 384);
      if (text) rows.push(text);
      if (rows.length === 100) break;
    }
    return { rows, query: current?.input.value ?? "", mounted: !!current?.host.isConnected };
  }
  let view = current;
  if (!view?.host.isConnected) {
    const host = document.createElement("div");
    host.dataset.miraPlugin = id;
    host.style.cssText = "all:initial;position:fixed;right:12px;z-index:2147483646";
    const shadow = host.attachShadow({ mode: "closed" });
    const box = document.createElement("details");
    box.style.cssText = "background:#fff;color:#212522;border:1px solid #ddd;border-radius:10px;padding:10px;width:240px;font:14px/1.5 system-ui;box-shadow:0 3px 16px #0002";
    const heading = document.createElement("summary");
    heading.textContent = title;
    heading.style.cursor = "pointer";
    const input = document.createElement("input");
    input.placeholder = "筛选";
    input.maxLength = 128;
    input.autocomplete = "off";
    // Outside the closed shadow root, shortcut handlers see a div rather than an editor.
    for (const type of ["keydown", "keypress", "keyup"]) {
      input.addEventListener(type, event => event.stopPropagation());
    }
    input.style.cssText = "width:100%;box-sizing:border-box;margin:8px 0";
    const output = document.createElement("div");
    output.style.cssText = "max-height:38vh;overflow:auto;overflow-wrap:anywhere;white-space:pre-line";
    box.append(heading, input, output);
    shadow.append(box);
    document.documentElement.append(host);
    view = { host, input, output };
    panels.set(id, view);
  }
  view.host.style.top = (12 + 48 * position) + "px";
  view.output.textContent = lines.join("\n");
  return true;
}

function attachPluginPage({ contents, account, allowedUrl, execute }) {
  let closed = false;
  let timer;
  const runs = new Map();
  const site = () => {
    if (closed || contents.isDestroyed()) return "";
    const url = allowedUrl(contents.getURL());
    return url ? new URL(url).origin : "";
  };
  const eligible = item => item.enabled && item.grants.includes(site());
  function invoke(params) {
    const code = "(" + panel.toString() + ")(" + JSON.stringify(params) + ")";
    return withObservationDeadline(contents.executeJavaScriptInIsolatedWorld(1002, [{ code }], false));
  }
  const read = (pkg, origin) => invoke({ op: "read", site: origin, id: pkg.id, selector: pkg.selector });
  async function probe(item) {
    if (!eligible(item) || contents.isLoadingMainFrame()) return;
    const origin = site();
    const sample = await read(item.pkg, origin);
    if (!sample || site() !== origin) throw new Error("PAGE_CHANGED");
    const result = await execute(item.pkg, { rows: sample.rows, query: "", state: item.data[origin] ?? "" });
    return { matched: sample.rows.length, output: result.lines.length };
  }
  async function tick(run) {
    const { item, origin } = run;
    const { pkg } = item;
    const valid = () => runs.get(pkg.id) === run && account.entries.get(pkg.id) === item && site() === origin;
    if (run.busy || run.error || !valid()) return;
    run.busy = true;
    try {
      const sample = await read(pkg, origin);
      if (!sample || !valid()) return;
      const signature = JSON.stringify([sample.rows, sample.query]);
      if (sample.mounted && run.last === signature) return;
      const input = { rows: sample.rows, query: sample.query, state: item.data[origin] ?? "" };
      const output = await execute(pkg, input);
      if (!valid()) return;
      if (output.state !== undefined && output.state !== input.state && (item.data[origin] ?? "") === input.state) {
        const previous = item.data;
        item.data = { ...previous, [origin]: output.state };
        try { account.save(pkg.id, item); }
        catch { item.data = previous; throw new Error("PLUGIN_STORAGE_FAILED"); }
      }
      const painted = await invoke({ op: "paint", site: origin, id: pkg.id, title: pkg.name,
        lines: output.lines, position: [...runs.keys()].indexOf(pkg.id) });
      if (painted && valid()) {
        run.last = signature;
        run.counts = { matched: sample.rows.length, output: output.lines.length };
      }
    } catch (error) {
      if (valid()) {
        run.last = undefined;
        run.counts = undefined;
        run.error = error.message === "PLUGIN_STORAGE_FAILED" ? error.message : "PLUGIN_EXECUTION_FAILED";
        await invoke({ op: "clear", site: origin, id: pkg.id }).catch(() => {});
      }
    } finally { run.busy = false; }
  }
  // A proposal belongs to this document, never to the whole account.
  let proposal;
  function stop() {
    proposal = undefined;
    clearInterval(timer);
    timer = undefined;
    runs.clear();
  }
  async function refresh(id) {
    const old = runs.get(id);
    runs.delete(id);
    if (!runs.size) { clearInterval(timer); timer = undefined; }
    if (old && !closed && old.origin === site()) {
      await invoke({ op: "clear", site: old.origin, id }).catch(() => {});
    }
    const item = account.entries.get(id);
    if (!item || !eligible(item) || runs.has(id)) return;
    const run = { item, origin: site() };
    runs.set(id, run);
    timer ??= setInterval(() => { for (const active of runs.values()) void tick(active); }, 600);
    await tick(run);
  }
  contents.on("did-navigate", stop);
  contents.on("render-process-gone", stop);
  function ready() {
    for (const id of account.entries.keys()) if (!runs.has(id)) void refresh(id);
  }
  contents.on("dom-ready", ready);
  contents.on("did-finish-load", ready);
  async function open(id) {
    const run = runs.get(id);
    if (!run?.last || !eligible(run.item) ||
        !await invoke({ op: "open", site: run.origin, id })) throw new Error("PAGE_CHANGED");
  }
  function status(item) {
    const run = runs.get(item.pkg.id);
    return { applicable: eligible(item), running: !!run?.last, error: run?.error, ...run?.counts };
  }
  return {
    account, refresh, probe, open, status,
    get proposal() { return proposal; },
    set proposal(value) { proposal = value; },
    close() { closed = true; stop(); },
  };
}
module.exports = { attachPluginPage };
