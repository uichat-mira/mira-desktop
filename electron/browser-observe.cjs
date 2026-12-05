"use strict";

// This code runs in a dedicated isolated world, never in the page's script
// world. Fixed extraction and interaction share the same scoped references.
const OBSERVE_WORLD = 1001;
const OBSERVE_TIMEOUT_MS = 5000;
const MAX_SCREENSHOT_BYTES = 1536 * 1024;

function extractPage(mode, snapshotId) {
  const excluded = 'input,textarea,select,script,style,template,noscript,[contenteditable]:not([contenteditable="false"]),[hidden],[aria-hidden="true"]';
  const compact = (value, limit) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  const privateNode = (node) => Boolean((node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest(excluded));
  const visible = (element) => {
    if (!element || element.closest('[hidden],[aria-hidden="true"]')) return false;
    const bounds = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return bounds.width > 0 && bounds.height > 0 && style.visibility !== "hidden" && style.visibility !== "collapse" && style.display !== "none";
  };

  const selection = window.getSelection();
  let selectedText = "";
  if (selection?.rangeCount && !privateNode(selection.anchorNode) && !privateNode(selection.focusNode)) {
    const fragment = selection.getRangeAt(0).cloneContents();
    fragment.querySelectorAll(excluded).forEach((node) => node.remove());
    selectedText = compact(fragment.textContent, 4000);
  }
  if (mode === "page") return { selection: selectedText };

  // Bounded DOM traversal; never serialize form values, HTML, script, or editable text.
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let text = "";
  let scanned = 0;
  let truncated = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++scanned > 5000) { truncated = true; break; }
    if (privateNode(node) || !visible(node.parentElement)) continue;
    const part = compact(node.nodeValue, 12000);
    if (!part) continue;
    if (text.length + part.length + 1 > 12000) {
      text = (text + " " + part).trim().slice(0, 12000);
      truncated = true;
      break;
    }
    text += (text ? " " : "") + part;
  }

  const selector = 'a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[role="link"],[role="checkbox"],[role="combobox"],[contenteditable="true"]';
  const elements = [];
  const refs = new Map();
  const elementWalker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_ELEMENT);
  scanned = 0;
  for (let element = elementWalker.nextNode(); element; element = elementWalker.nextNode()) {
    if (++scanned > 5000) { truncated = true; break; }
    if (!element.matches(selector) || !visible(element)) continue;
    if (elements.length === 100) { truncated = true; break; }
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role") ||
      ({ a: "link", button: "button", input: element.type === "checkbox" ? "checkbox" : "textbox", textarea: "textbox", select: "combobox" }[tag] || "generic");
    const ref = snapshotId + ":" + (elements.length + 1);
    const label = element.labels?.[0];
    const safeLabel = label && !label.querySelector(excluded) ? label.innerText : "";
    const name = element.getAttribute("aria-label") || safeLabel ||
      element.getAttribute("placeholder") || element.getAttribute("name") ||
      (!privateNode(element) && !element.querySelector(excluded) ? element.innerText : "");
    refs.set(ref, element);
    elements.push({
      ref,
      role: compact(role, 64),
      name: compact(name, 160),
      tag,
      disabled: Boolean(element.disabled || element.getAttribute("aria-disabled") === "true"),
    });
  }
  globalThis.__miraChujieObserveRefs = refs;
  globalThis.__miraChujieSnapshotId = snapshotId;
  return { selection: selectedText, text, elements, truncated, viewport: {scrollX:window.scrollX,scrollY:window.scrollY,width:window.innerWidth,height:window.innerHeight} };
}

function withObservationDeadline(pending, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(reject, new Error("Browser observation cancelled"));
    const timer = setTimeout(() => finish(reject, new Error("Browser observation timed out")), OBSERVE_TIMEOUT_MS);
    function finish(callback, value) {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      callback(value);
    }
    signal?.addEventListener("abort", abort, { once: true });
    Promise.resolve(pending).then(value => finish(resolve, value), error => finish(reject, error));
    if (signal?.aborted) abort();
  });
}

async function observeContents(contents, mode, snapshotId, signal) {
  if (signal?.aborted) throw new Error("Browser observation cancelled");
  if (mode === "page" || mode === "snapshot") {
    const code = "(" + extractPage.toString() + ")(" + JSON.stringify(mode) + "," + JSON.stringify(snapshotId) + ")";
    return withObservationDeadline(contents.executeJavaScriptInIsolatedWorld(OBSERVE_WORLD, [{ code }], false), signal);
  }
  throw new Error("Unknown browser observation mode");
}

async function captureContents(contents, bounds, signal) {
  if (signal?.aborted) throw new Error("Browser observation cancelled");
  if (!bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error("Browser has no live viewport");
  const width = Math.min(bounds.width, 1600);
  const height = Math.min(bounds.height, 1200);
  const image = await withObservationDeadline(contents.capturePage({ x: 0, y: 0, width, height }, { stayHidden: true }), signal);
  if (image.isEmpty()) throw new Error("Browser screenshot unavailable");
  const size = image.getSize();
  const scale = Math.min(1, 1600 / size.width, 1200 / size.height);
  const bounded = scale < 1 ? image.resize({ width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)) }) : image;
  const bytes = bounded.toJPEG(75);
  if (bytes.length > MAX_SCREENSHOT_BYTES) throw new Error("Browser screenshot exceeds size limit");
  return { screenshot: { mimeType: "image/jpeg", data: bytes.toString("base64"), ...bounded.getSize(), cropped: width !== bounds.width || height !== bounds.height } };
}

async function isLiveElementRef(contents, ref, signal) {
  const code = "Boolean(globalThis.__miraChujieObserveRefs?.get(" + JSON.stringify(ref) + ")?.isConnected)";
  return withObservationDeadline(contents.executeJavaScriptInIsolatedWorld(OBSERVE_WORLD, [{ code }], false), signal);
}

module.exports = { observeContents, captureContents, isLiveElementRef, withObservationDeadline, OBSERVE_WORLD };
