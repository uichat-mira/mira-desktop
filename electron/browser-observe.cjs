"use strict";

// Only the fixed, privacy-filtered selection reader remains during native DevTools replacement.
const OBSERVE_WORLD = 1001;
const OBSERVE_TIMEOUT_MS = 5000;
const MAX_SCREENSHOT_BYTES = 1536 * 1024;

function readSelection() {
  const excluded = 'input,textarea,select,script,style,template,noscript,[contenteditable]:not([contenteditable="false"]),[hidden],[aria-hidden="true"]';
  const compact = (value, limit) => String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  const privateNode = (node) => Boolean((node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest(excluded));

  const selection = window.getSelection();
  let selectedText = "";
  if (selection?.rangeCount && !privateNode(selection.anchorNode) && !privateNode(selection.focusNode)) {
    const fragment = selection.getRangeAt(0).cloneContents();
    fragment.querySelectorAll(excluded).forEach((node) => node.remove());
    selectedText = compact(fragment.textContent, 4000);
  }
  return { selection: selectedText };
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

async function observePageSelection(contents, signal) {
  if (signal?.aborted) throw new Error("Browser observation cancelled");
  const code = "(" + readSelection.toString() + ")()";
  return withObservationDeadline(contents.executeJavaScriptInIsolatedWorld(OBSERVE_WORLD, [{ code }], false), signal);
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

module.exports = { observePageSelection, captureContents, withObservationDeadline };
