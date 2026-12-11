"use strict";

// Fixed page selection reader; structural observations use Chromium native accessibility.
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

// One bounded, Main-owned read transaction. Do not borrow a debugger attached
// by DevTools or another consumer. Closing this scope also revokes child sessions.
async function withNativeObservation(record, signal, operation) {
  const debuggerApi = record.view.webContents.debugger;
  if (signal?.aborted) throw new Error("Browser observation cancelled");
  if (record.closeDebugger || debuggerApi.isAttached()) throw new Error("Browser debugger already in use");
  debuggerApi.attach("1.3");
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    debuggerApi.removeListener("detach", detached);
    if (record.closeDebugger === close) record.closeDebugger = null;
    if (debuggerApi.isAttached()) debuggerApi.detach();
  };
  const detached = () => {
    closed = true;
    debuggerApi.removeListener("detach", detached);
    if (record.closeDebugger === close) record.closeDebugger = null;
  };
  record.closeDebugger = close;
  debuggerApi.on("detach", detached);
  const call = async (method, params = {}, sessionId) => {
    if (closed || signal?.aborted) throw new Error("Browser debugger detached");
    const result = await debuggerApi.sendCommand(method, params, sessionId);
    if (closed || signal?.aborted) throw new Error("Browser debugger detached");
    return result;
  };
  try {
    return await withObservationDeadline(operation(call, debuggerApi), signal);
  } finally { close(); }
}

const MAX_SNAPSHOT_CHARS = 24000;
const PRIVATE_ROLES = new Set(["textbox","searchbox","combobox","spinbutton"]);
const isEditable = node => PRIVATE_ROLES.has(node.role?.value) ||
  node.properties?.some(p => p.name === "editable" && Boolean(p.value?.value));

// Chromium supplies the tree, roles and accessible names. Project only
// semantic names/text, never raw AX values, editable descendants or DOM attributes.
function projectAX(nodes, frame, budget) {
  const byId = new Map(nodes.map(node => [node.nodeId,node]));
  const children = new Set(nodes.flatMap(node => node.childIds ?? []));
  const lines = [];
  const seen = new Set();
  const stack = nodes.filter(node => !children.has(node.nodeId)).reverse().map(node => ({node,depth:0}));
  while (stack.length) {
    const {node,depth} = stack.pop();
    if (!node || seen.has(node.nodeId)) continue;
    seen.add(node.nodeId);
    const role = String(node.role?.value ?? "");
    if (isEditable(node)) {
      // An editable's accessible name can itself contain its current text.
      const line = "  ".repeat(Math.min(depth,12)) + role + " [editable]";
      if (budget.used + line.length + 1 <= MAX_SNAPSHOT_CHARS) {
        budget.used += line.length + 1; lines.push(line);
      } else budget.truncated = true;
      continue;
    }
    if (!node.ignored && role !== "InlineTextBox") {
      const name = String(node.name?.value ?? "").replace(/\s+/g," ").trim();
      if (name) {
        const line = "  ".repeat(Math.min(depth,12)) + role + ": " + name;
        const remaining = MAX_SNAPSHOT_CHARS - budget.used;
        if (remaining <= 0) { budget.truncated = true; break; }
        lines.push(line.slice(0,remaining));
        budget.used += Math.min(line.length+1,remaining);
        if (line.length+1 > remaining) { budget.truncated = true; break; }
      }
    }
    for (const id of [...(node.childIds ?? [])].reverse()) {
      stack.push({node:byId.get(id),depth:depth + (node.ignored ? 0 : 1)});
    }
  }
  return {frame, lines};
}

async function snapshotContents(record, signal) {
  return withNativeObservation(record,signal,async (call,debuggerApi) => {
    // Flattened target sessions cover OOPIFs, not unrelated tabs/workers.
    const sessions = new Map();
    const pending = [];
    const attach = sessionId => call("Target.setAutoAttach",{
      autoAttach:true,waitForDebuggerOnStart:false,flatten:true,
      filter:[{type:"iframe",exclude:false},{exclude:true}],
    },sessionId);
    const onMessage = (_event,method,params) => {
      if (method === "Target.attachedToTarget" && params.targetInfo?.type === "iframe") {
        const id = params.sessionId;
        sessions.set(id,params.targetInfo.targetId);
        // Recursively discover nested cross-process frames.
        pending.push(attach(id).then(()=>null,error=>error));
      } else if (method === "Target.detachedFromTarget") sessions.delete(params.sessionId);
    };
    debuggerApi.on("message",onMessage);
    try {
      await attach();
      const collectFrames = async () => {
        // Page.getFrameTree is scoped to this target. Native target events can
        // arrive just after setAutoAttach; drain recursive attaches as they arrive.
        const frames = new Map();
        const visit = (tree, sessionId) => {
          const frame = tree.frame;
          frames.set(frame.id,{frame,sessionId});
          for (const child of tree.childFrames ?? []) visit(child,sessionId);
        };
        for (const sessionId of [undefined,...sessions.keys()]) {
          const {frameTree} = await call("Page.getFrameTree",{},sessionId);
          visit(frameTree,sessionId);
        }
        return frames;
      };
      let frames, budget, sections;
      for (let attempt=0;attempt<2;attempt++) {
        for (let i=0;i<pending.length;i++) {
          const error = await pending[i];
          if (error) throw error;
        }
        const beforeSessions = [...sessions.keys()].join(",");
        frames = await collectFrames();
        budget = {used:0,truncated:false};
        sections = [];
        try {
          for (const {frame,sessionId} of frames.values()) {
            const {nodes} = await call("Accessibility.getFullAXTree",{frameId:frame.id},sessionId);
            sections.push(projectAX(nodes,sections.length+1,budget));
            if (budget.truncated) break;
          }
        } catch (error) {
          // The frame may have moved to an OOPIF during initial navigation.
          // Re-read native topology once; never omit an inaccessible frame.
          if (attempt === 0 && /frame.*not found|session.*not found/i.test(error.message)) continue;
          throw error;
        }
        const afterFrames = await collectFrames();
        const identity = map => JSON.stringify([...map].map(([id,{frame,sessionId}])=>[id,frame.loaderId,sessionId]));
        if (beforeSessions === [...sessions.keys()].join(",") && identity(frames) === identity(afterFrames)) break;
        if (attempt === 1) throw new Error("Browser frame topology changed during observation");
      }
      // No node/target IDs are granted to the model until C02 supplies
      // action identity and lifetime. Frame numbering is display-only.
      const text = sections.map(s => "[Frame "+s.frame+"]\n"+(s.lines.length ? s.lines.join("\n") : "[No accessible text yet]")).join("\n");
      const {cssVisualViewport} = await call("Page.getLayoutMetrics");
      return {text,truncated:budget.truncated,frameCount:frames.size,viewport:{
        width:cssVisualViewport.clientWidth,height:cssVisualViewport.clientHeight,
        scrollX:cssVisualViewport.pageX,scrollY:cssVisualViewport.pageY,
      }};
    } finally {debuggerApi.removeListener("message",onMessage);}
  });
}

async function captureContents(record, signal) {
  if (!record.bounds || record.bounds.width <= 0 || record.bounds.height <= 0) throw new Error("Browser has no live viewport");
  return withNativeObservation(record,signal,async call => {
    const {data} = await call("Page.captureScreenshot",{format:"jpeg",quality:75,fromSurface:true});
    const encoded = Buffer.from(data,"base64");
    const image = require("electron").nativeImage.createFromBuffer(encoded);
    if (image.isEmpty()) throw new Error("Browser screenshot unavailable");
    const size = image.getSize();
    const scale = Math.min(1, 1600 / size.width, 1200 / size.height);
    const bounded = scale < 1 ? image.resize({width:Math.max(1,Math.floor(size.width*scale)),height:Math.max(1,Math.floor(size.height*scale))}) : image;
    const bytes = scale < 1 ? bounded.toJPEG(75) : encoded;
    if (bytes.length > MAX_SCREENSHOT_BYTES) throw new Error("Browser screenshot exceeds size limit");
    return {screenshot:{mimeType:"image/jpeg",data:bytes.toString("base64"),...bounded.getSize(),cropped:false}};
  });
}

module.exports = { observePageSelection, snapshotContents, captureContents, withObservationDeadline };
