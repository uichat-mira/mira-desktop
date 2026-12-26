"use strict";

const { withNativeSession, withFrameTargets, withObservationDeadline } = require("./browser-observe.cjs");

const rejected = (reason,detail) => ({outcome:"rejected",reason,...(detail ? {detail} : {})});
const stale = () => rejected("stale_snapshot");
const uncertain = detail => ({outcome:"uncertain",reason:"action_may_have_taken_effect_observe_before_retry",detail});
const viewport = async (call,sessionId) => (await call("Page.getLayoutMetrics",{},sessionId)).cssVisualViewport;

// Only fixed functions run in an isolated execution context. Model arguments
// are serialized data; no arbitrary expressions, selectors or event synthesis.
async function resolveElement(call, collectFrames, target) {
  const frames = await collectFrames();
  const entry = frames.get(target.frameId);
  if (!entry || entry.frame.loaderId !== target.loaderId) return null;
  const {sessionId} = entry;
  const {executionContextId} = await call("Page.createIsolatedWorld",{
    frameId:target.frameId,worldName:"mira-chujie-native",
  },sessionId);
  let {object} = await call("DOM.resolveNode",{backendNodeId:target.backendNodeId,executionContextId},sessionId);
  if (!object?.objectId) return null;
  // An AX StaticText reference can identify a text node rather than its
  // containing element. Resolve that native node's element, not its role.
  const {result:elementObject}=await call("Runtime.callFunctionOn",{
    objectId:object.objectId,functionDeclaration:"function(){return this.nodeType===3?this.parentElement:this}",returnByValue:false,
  },sessionId);
  if(!elementObject?.objectId)return null;
  object=elementObject;
  const {node}=await call("DOM.describeNode",{objectId:object.objectId},sessionId);
  const backendNodeId=node.backendNodeId;
  const evaluate = async (functionDeclaration,args=[]) => {
    const result = await call("Runtime.callFunctionOn",{
      objectId:object.objectId,functionDeclaration,arguments:args,returnByValue:true,
    },sessionId);
    if (result.exceptionDetails) throw new Error("Native element evaluation failed");
    return result.result.value;
  };
  const state = await evaluate("function(){return {connected:this.isConnected===true,element:this.nodeType===1,forbidden:this.matches?.('input[type=password],input[type=file]')===true||this instanceof HTMLLabelElement&&this.control?.matches('input[type=password],input[type=file]')===true,disabled:this.matches?.(':disabled,[aria-disabled=true]')===true,textInput:this instanceof HTMLTextAreaElement || this instanceof HTMLInputElement && ['text','search','tel','url','email','number'].includes(this.type),readonly:this.readOnly===true}}");
  if (!state?.connected || !state.element) return null;
  return {frames,entry,sessionId,executionContextId,evaluate,state,backendNodeId};
}

async function isCurrentNativeElement(record,target) {
  if (!target) return false;
  try {
    return await withNativeSession(record,undefined,(call,api)=>withFrameTargets(call,api,async collect=>
      Boolean(await resolveElement(call,collect,target))));
  } catch {return false;}
}

async function frameStillCurrent(collectFrames,target,sessionId) {
  const current = (await collectFrames()).get(target.frameId);
  return current?.frame.loaderId === target.loaderId && current.sessionId === sessionId;
}

// Native quads and hit testing are the source of coordinates. Cross-process
// frames have local coordinates: prove every enclosing OOPIF owner is also
// hit in its parent target. Reject non-axis-aligned/transformed geometry
// rather than sending input through an unverified parent surface.
async function verifyParentHit(call, frames, sessions, sessionId, x, y) {
  for (let depth=0;sessionId;depth++) {
    if (depth>=16) return false;
    const child = frames.get(sessions.get(sessionId));
    const parent = child && frames.get(child.frame.parentId);
    if (!parent || parent.sessionId===sessionId) return false;
    const {backendNodeId} = await call("DOM.getFrameOwner",{frameId:child.frame.id},parent.sessionId);
    const {model} = await call("DOM.getBoxModel",{backendNodeId},parent.sessionId);
    const q=model.content;
    const axisAligned = Math.abs(q[1]-q[3])<1 && Math.abs(q[2]-q[4])<1 &&
      Math.abs(q[5]-q[7])<1 && Math.abs(q[6]-q[0])<1;
    const border=model.border;
    if (!axisAligned || Math.abs((border[2]-border[0])-model.width)>1 ||
        Math.abs((border[5]-border[1])-model.height)>1 ||
        x<0 || y<0 || x>=q[2]-q[0] || y>=q[5]-q[1]) return false;
    x+=q[0];y+=q[1];
    const hit=await call("DOM.getNodeForLocation",{x:Math.round(x),y:Math.round(y),includeUserAgentShadowDOM:false},parent.sessionId);
    if(hit.backendNodeId!==backendNodeId || hit.frameId!==parent.frame.id) return false;
    sessionId=parent.sessionId;
  }
  return true;
}

async function pointForElement(call,element,target,sessions) {
  const {sessionId,executionContextId,evaluate,frames,backendNodeId}=element;
  const {quads}=await call("DOM.getContentQuads",{backendNodeId},sessionId);
  const v=await viewport(call,sessionId);
  for(const q of quads??[]) {
    const x=Math.round((q[0]+q[2]+q[4]+q[6])/4),y=Math.round((q[1]+q[3]+q[5]+q[7])/4);
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=v.clientWidth||y>=v.clientHeight)continue;
    const hit=await call("DOM.getNodeForLocation",{x,y,includeUserAgentShadowDOM:false},sessionId);
    if(hit.frameId!==target.frameId)continue;
    if(hit.backendNodeId!==backendNodeId) {
      const {object}=await call("DOM.resolveNode",{backendNodeId:hit.backendNodeId,executionContextId},sessionId);
      if(!object?.objectId || !await evaluate("function(hit){return this.isConnected && this.contains(hit)}",[{objectId:object.objectId}]))continue;
    }
    if(await verifyParentHit(call,frames,sessions,sessionId,x,y))return {x,y};
  }
  return null;
}

async function nativeAction(record,action,target,assertCurrent,markDispatched,canFinishClick) {
  let effect=false;
  const dispatch=()=>{assertCurrent();effect=true;markDispatched();};
  try {
    return await withNativeSession(record,undefined,async (call,api)=>{
      assertCurrent();
      // Enable only for an actual native operation, not for idle tabs.
      await call("Emulation.setFocusEmulationEnabled",{enabled:true});
      try {
        if (!target) {
          // Input is dispatched to the actual root Chromium surface. CSS
          // viewport coordinates also hit canvas, shadow DOM and subframes.
          const mouse = (type,x,y,extra={}) => call("Input.dispatchMouseEvent",{type,x,y,...extra});
          if ("x" in action) {
            const v=await viewport(call);
            const inView=(x,y)=>x>=0&&y>=0&&x<v.clientWidth&&y<v.clientHeight;
            if (!inView(action.x,action.y) || (action.kind==="drag"&&!inView(action.toX,action.toY)))
              return rejected("point_outside_viewport");
          }
          if(action.kind==="zoom") {
            dispatch();
            record.view.webContents.setZoomFactor(action.factor);
            return {outcome:"dispatched",zoomFactor:record.view.webContents.getZoomFactor()};
          }
          if(action.kind==="type" || action.kind==="press") {
            // Preserve the existing human-only password/file entry boundary
            // for generic keyboard input, including cross-origin frames.
            const forbidden=await withFrameTargets(call,api,async collect=>{
              for(const {frame,sessionId} of (await collect()).values()){
                const {executionContextId}=await call("Page.createIsolatedWorld",{frameId:frame.id,worldName:"mira-chujie-native"},sessionId);
                const {result}=await call("Runtime.evaluate",{expression:"(()=>{let el=document.activeElement;while(el?.shadowRoot?.activeElement)el=el.shadowRoot.activeElement;return !!(document.hasFocus()&&el?.matches('input[type=password],input[type=file]'))})()",contextId:executionContextId,returnByValue:true},sessionId);
                if(result.value===true)return true;
              }
              return false;
            });
            if(forbidden)return rejected("unsupported_element");
            dispatch();
            if(action.kind==="type") await call("Input.insertText",{text:action.text});
            else {
              const key={key:action.key,code:action.code,windowsVirtualKeyCode:action.keyCode,modifiers:action.modifiers};
              await call("Input.dispatchKeyEvent",{type:"rawKeyDown",...key});
              if(!canFinishClick())return uncertain("Target changed after native key press");
              await call("Input.dispatchKeyEvent",{type:"keyUp",...key});
            }
            return {outcome:"dispatched"};
          }
          const {x,y}=action;
          if(action.kind==="scroll") {
            const {frameTree}=await call("Page.getFrameTree");
            const {executionContextId}=await call("Page.createIsolatedWorld",{frameId:frameTree.frame.id,worldName:"mira-chujie-native"});
            dispatch();
            await mouse("mouseWheel",x,y,{deltaX:action.deltaX,deltaY:action.deltaY});
            await call("Runtime.evaluate",{expression:"new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))",contextId:executionContextId,awaitPromise:true,returnByValue:true});
          } else if(action.kind==="move") {
            dispatch();
            await mouse("mouseMoved",x,y);
          } else {
            await call("Page.setInterceptFileChooserDialog",{enabled:true,cancel:true});
            dispatch();
            await mouse("mousePressed",x,y,{button:"left",buttons:1,clickCount:1});
            if(!canFinishClick())return uncertain("Target changed after native mouse press");
            if(action.kind==="drag") {
              try {assertCurrent();}
              catch(error) {
                if(canFinishClick())await mouse("mouseReleased",x,y,{button:"left",buttons:0,clickCount:1});
                return uncertain(String(error.message));
              }
              await mouse("mouseMoved",action.toX,action.toY,{button:"left",buttons:1});
              if(!canFinishClick())return uncertain("Target changed during native drag");
            }
            await mouse("mouseReleased",action.kind==="drag"?action.toX:x,action.kind==="drag"?action.toY:y,{button:"left",buttons:0,clickCount:1});
          }
          return {outcome:"dispatched"};
        }
        return await withFrameTargets(call,api,async(collect,sessions)=>{
          const element=await resolveElement(call,collect,target);
          if(!element)return stale();
          const {state,sessionId,evaluate}=element;
          if(state.forbidden)return rejected("unsupported_element");
          if(state.disabled)return rejected("element_disabled");
          if(action.kind==="fill" && (!state.textInput||state.readonly))return rejected("element_not_editable");
          assertCurrent();
          await call("DOM.scrollIntoViewIfNeeded",{backendNodeId:element.backendNodeId},sessionId);
          // Hidden Chromium views can have layout before the compositor
          // has processed focus/scroll. Await native renderer frame callbacks
          // before using native hit testing, not a timed sleep.
          if(action.kind==="click"){
            await withObservationDeadline(call("Runtime.evaluate",{expression:"new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))",contextId:element.executionContextId,awaitPromise:true,returnByValue:true},sessionId));
            assertCurrent();
          }
          const point=await pointForElement(call,element,target,sessions);
          if(!point)return rejected("element_not_hittable");
          if(!await frameStillCurrent(collect,target,sessionId))return stale();
          assertCurrent();
          if(action.kind==="fill") {
            // Select through the native input element; never set value or
            // manufacture input/change. Input.insertText also handles clearing.
            dispatch();
            await call("DOM.focus",{backendNodeId:element.backendNodeId},sessionId);
            if(!await evaluate("function(){if(!this.isConnected||this.getRootNode().activeElement!==this||this.readOnly||this.disabled||this.matches('input[type=password],input[type=file]'))return false;this.select();return this.getRootNode().activeElement===this}"))
              return uncertain("Text target lost focus after native focus");
            if(!await frameStillCurrent(collect,target,sessionId))return uncertain("Document changed after focus");
            assertCurrent();
            await call("Input.insertText",{text:action.value},sessionId);
            const valueConfirmed=await evaluate("function(value){return this.isConnected&&this.value===value}",[{value:action.value}]);
            return {outcome:"dispatched",valueConfirmed};
          }
          // A pressed button and its release form a single already-dispatched
          // operation. Handoff drains the pair; never issue a fresh action.
          dispatch();
          await call("Input.dispatchMouseEvent",{type:"mousePressed",...point,button:"left",buttons:1,clickCount:1},sessionId);
          if(!canFinishClick() || !await frameStillCurrent(collect,target,sessionId) || !canFinishClick())return uncertain("Target changed after native mouse press");
          await call("Input.dispatchMouseEvent",{type:"mouseReleased",...point,button:"left",buttons:0,clickCount:1},sessionId);
          return {outcome:"dispatched"};
        });
      } finally {await call("Emulation.setFocusEmulationEnabled",{enabled:false});}
    },false);
  } catch(error) {
    const detail=String(error?.message??error).slice(0,300);
    if(effect)return uncertain(detail);
    if(/node.*not found|could not find node|no node with given id|frame.*not found|cannot find context/i.test(detail))return stale();
    return rejected("native_action_failed",detail);
  }
}

module.exports = {nativeAction,isCurrentNativeElement};

