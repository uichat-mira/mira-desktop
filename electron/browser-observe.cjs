"use strict";

// Fixed page selection reader; structural observations use Chromium native accessibility.
const { randomUUID } = require("node:crypto");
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

// One Main-owned CDP transaction. Do not borrow a debugger attached
// by DevTools or another consumer. Closing this scope also revokes child sessions.
async function withNativeSession(record, signal, operation, bounded = true) {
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
    const pending = operation(call, debuggerApi);
    return bounded ? await withObservationDeadline(pending, signal) : await pending;
  } finally { close(); }
}

const MAX_SNAPSHOT_CHARS = 24000;
const PRIVATE_ROLES = new Set(["textbox","searchbox","combobox","spinbutton"]);
const ACTION_ROLES = new Set(["button","link","checkbox","radio","switch","tab","menuitem",
  "menuitemcheckbox","menuitemradio","option","treeitem","combobox","textbox","searchbox","spinbutton"]);
const namedByLabel = node => node.name?.sources?.some(source =>
  !source.superseded && !source.invalid && source.value?.value === node.name?.value &&
  (source.type === "relatedElement" || source.type === "placeholder" ||
    (source.type === "attribute" && ["aria-label","title"].includes(source.attribute))));
const compactName = value => String(value ?? "").replace(/\s+/g," ").trim().slice(0,512);

const isEditable = node => PRIVATE_ROLES.has(node.role?.value) ||
  node.properties?.some(p => p.name === "editable" && Boolean(p.value?.value));

// Chromium supplies the tree, roles and accessible names. Project only
// semantic names/text, never raw AX values, editable descendants or DOM attributes.
function projectAX(nodes, frame, budget, addElement) {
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
    const editable = isEditable(node);
    const name = editable && !namedByLabel(node) ? "" : String(node.name?.value ?? "").replace(/\s+/g," ").trim();
    if (!node.ignored && ACTION_ROLES.has(role) && node.backendDOMNodeId &&
        !node.properties?.some(p=>p.name==="disabled" && p.value?.value)) {
      addElement(node.backendDOMNodeId,role,compactName(name));
    }
    if (editable) {
      // An editable's accessible name can itself contain its current text.
      const line = "  ".repeat(Math.min(depth,12)) + role + " [editable]" + (name ? ": "+name : "");
      if (budget.used + line.length + 1 <= MAX_SNAPSHOT_CHARS) {
        budget.used += line.length + 1; lines.push(line);
      } else budget.truncated = true;
      continue;
    }
    if (!node.ignored && role !== "InlineTextBox") {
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

async function withFrameTargets(call,debuggerApi,operation) {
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
        for (let i=0;i<pending.length;i++) {
          const error = await pending[i];
          if (error) throw error;
        }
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
      return await operation(collectFrames,sessions);
    } finally {debuggerApi.removeListener("message",onMessage);}
}

async function snapshotContents(record, signal) {
  return withNativeSession(record,signal,(call,debuggerApi) => withFrameTargets(call,debuggerApi,async (collectFrames,sessions) => {
      let frames, budget, sections, elements, refs;
      const snapshotId = randomUUID();
      for (let attempt=0;attempt<2;attempt++) {
        const beforeSessions = [...sessions.keys()].join(",");
        frames = await collectFrames();
        budget = {used:0,truncated:false};
        sections = [];
        elements = [];
        refs = new Map();
        try {
          for (const {frame,sessionId} of frames.values()) {
            const {nodes} = await call("Accessibility.getFullAXTree",{frameId:frame.id},sessionId);
            const frameNumber = sections.length+1;
            sections.push(projectAX(nodes,frameNumber,budget,(backendNodeId,role,name)=>{
              if (!frame.loaderId || elements.length >= 250) return;
              const ref = snapshotId+":"+(elements.length+1);
              refs.set(ref,{backendNodeId,frameId:frame.id,loaderId:frame.loaderId,role});
              elements.push({ref,role,name,frame:frameNumber});
            }));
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
      // Native IDs stay in Main; refs are scoped to this one snapshot/lease.
      const text = sections.map(s => "[Frame "+s.frame+"]\n"+(s.lines.length ? s.lines.join("\n") : "[No accessible text yet]")).join("\n");
      const {cssVisualViewport} = await call("Page.getLayoutMetrics");
      return {snapshotId,elements,refs,text,truncated:budget.truncated,frameCount:frames.size,viewport:{
        width:cssVisualViewport.clientWidth,height:cssVisualViewport.clientHeight,
        scrollX:cssVisualViewport.pageX,scrollY:cssVisualViewport.pageY,
      }};
  }));
}

async function captureContents(record, signal) {
  if (!record.bounds || record.bounds.width <= 0 || record.bounds.height <= 0) throw new Error("Browser has no live viewport");
  return withNativeSession(record,signal,async call => {
    // A scoped Chromium capture session keeps the compositor active even
    // after a presented View is hidden. No streamed frame is consumed.
    await call("Page.startScreencast",{format:"jpeg",quality:1,maxWidth:1,maxHeight:1,everyNthFrame:1});
    let data;
    try {
      ({data}=await call("Page.captureScreenshot",{format:"jpeg",quality:75,fromSurface:true}));
    } finally {
      await call("Page.stopScreencast");
    }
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

module.exports = { observePageSelection, snapshotContents, captureContents, withObservationDeadline, withNativeSession, withFrameTargets };
