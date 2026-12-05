"use strict";

// Main-owned, fixed isolated-world commands. Model values are data, never JS.
const { withObservationDeadline, OBSERVE_WORLD } = require("./browser-observe.cjs");
const REF = /^[0-9a-f-]{36}:[1-9][0-9]{0,2}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const exact = (obj, keys) => Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj,k));

function validBrowserAction(a) {
  if (!a || typeof a !== "object" || Array.isArray(a)) return false;
  if (a.kind === "navigate") return exact(a,["kind","url"]) && typeof a.url === "string" && a.url.length > 0 && a.url.length <= 16384;
  if (a.kind === "click") return exact(a,["kind","ref"]) && typeof a.ref === "string" && REF.test(a.ref);
  if (a.kind === "fill") return exact(a,["kind","ref","value"]) && typeof a.ref === "string" && REF.test(a.ref) && typeof a.value === "string" && a.value.length <= 4000;
  if (a.kind === "scroll") return exact(a,["kind","snapshotId","x","y"]) && typeof a.snapshotId === "string" && UUID.test(a.snapshotId) &&
    [a.x,a.y].every(n => Number.isInteger(n) && Math.abs(n) <= 2000) && (a.x !== 0 || a.y !== 0);
  return false;
}

function executeFixedAction(action, snapshotId, expectedUrl, expiresAt) {
  const reject = reason => ({ outcome:"rejected", reason });
  if (Date.now() >= expiresAt || location.href !== expectedUrl || globalThis.__miraChujieSnapshotId !== snapshotId) {
    return reject("stale_snapshot");
  }
  const refs = globalThis.__miraChujieObserveRefs;
  // The same snapshot can authorize at most one mutation, even when a
  // dispatch races with a timeout or the renderer changes page.
  globalThis.__miraChujieSnapshotId = null;
  globalThis.__miraChujieObserveRefs = null;
  if (action.kind === "scroll") {
    const before = {x:window.scrollX,y:window.scrollY};
    window.scrollBy({left:action.x,top:action.y,behavior:"instant"});
    const after = {x:window.scrollX,y:window.scrollY};
    return {outcome:"dispatched",scroll:{before,after,moved:before.x!==after.x||before.y!==after.y}};
  }
  const el = refs?.get(action.ref);
  if (!el || !el.isConnected || el.ownerDocument !== document) return reject("stale_element");
  const bounds = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  if (!bounds.width || !bounds.height || style.visibility !== "visible" ||
      style.display === "none" || el.closest("[hidden],[aria-hidden='true'],[inert]") ||
      el.matches(":disabled") || el.closest("[aria-disabled='true']")) return reject("element_not_actionable");
  // Do not invoke file pickers or arbitrary editable / script surfaces.
  if (el.tagName === "INPUT" && ["file","password"].includes(el.type)) return reject("unsupported_sensitive_control");
  if (action.kind === "click") {
    if (!el.matches("a[href],button,input:not([type='hidden']),textarea,select,[role='button'],[role='link'],[role='checkbox'],[role='combobox']")) return reject("unsupported_click_target");
    HTMLElement.prototype.click.call(el);
    return {outcome:"dispatched"};
  }
  if (action.kind === "fill") {
    const textarea = el instanceof HTMLTextAreaElement;
    const input = el instanceof HTMLInputElement && ["text","search","email","url","tel","number"].includes(el.type);
    if ((!textarea && !input) || el.readOnly) return reject("unsupported_fill_target");
    const setter = Object.getOwnPropertyDescriptor(textarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,"value")?.set;
    if (!setter || (el.maxLength >= 0 && action.value.length > el.maxLength)) return reject("invalid_value");
    // Chromium may normalize/reject input (e.g. number); check exact value
    // before dispatch. Never include form values in tool results.
    if (input && el.type === "number" && action.value !== "" && !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(action.value)) return reject("invalid_value");
    setter.call(el,action.value);
    if (el.value !== action.value) return {outcome:"uncertain",reason:"value_normalized"};
    el.dispatchEvent(new Event("input",{bubbles:true,composed:true}));
    el.dispatchEvent(new Event("change",{bubbles:true}));
    return {outcome:"dispatched"};
  }
  return reject("unsupported_action");
}

async function interactContents(contents, action, snapshotId, url, signal, onDispatch) {
  if (signal?.aborted) throw new Error("Browser action cancelled before dispatch");
  const expiresAt = Date.now() + 4000;
  const code = "(" + executeFixedAction.toString() + ")(" + [action,snapshotId,url,expiresAt].map(v=>JSON.stringify(v)).join(",") + ")";
  const pending=contents.executeJavaScriptInIsolatedWorld(OBSERVE_WORLD,[{code}],false);
  onDispatch(pending);
  return withObservationDeadline(pending,signal);
}

module.exports = {validBrowserAction, interactContents};
