import type { ToolImplementation } from "../core/definitions.js";
import { interactChujie, type ChujieAction } from "@/services/chujie-observation.service.js";

export const chujieActTool: ToolImplementation = {
  definition: {
    id: "chujie_act",
    title: "Chujie Browser Interact",
    description: "Operate the same live Chujie native Tab. Use navigate with an HTTP(S) URL; loading=true is not page ready. Click/fill using a fresh snapshot ref, or use native click/move/drag/scroll at CSS viewport coordinates from screenshot or snapshot. Screenshot pixels may differ from CSS viewport; multiply capture pixels by screenshot.cssWidth/screenshot.width and screenshot.cssHeight/screenshot.height (also apply Pi resize notes if present). Scroll has a location (x,y) and deltaX/deltaY. Type inserts text at the focused element; press dispatches a key with DOM key/code, Windows virtual keyCode, modifiers bitmask (Alt=1 Ctrl=2 Meta=4 Shift=8). Zoom sets the Tab zoom factor. Re-observe after layout changes; ref actions invalidate the snapshot. A dispatched action is not proof of the page result. For fill verify valueConfirmed=true. Use tabId from chujie_look tabs, or new only with navigate. Login/verification and native file dialogs require human participation; no arbitrary JS/raw CDP. Respect human_control/control_changed; ask for the same Tab back. popupRequests describe denied background popups, not opened Tabs. Never blindly replay uncertain actions. For a Chujie plugin use skill://chujie-plugin/SKILL.md. Test or request user review on this origin only. No installation authority.",
    domain: "browser_action", source: "internal", mode: "sync",
    inputSchema: {
      type:"object", additionalProperties:false, required:["tabId","action"],
      properties:{
        tabId:{type:"string",minLength:1,maxLength:300,description:"Live opaque Tab ID from chujie_look tabs, or new for background navigation."},
        action:{
          oneOf:[
            {type:"object",additionalProperties:false,required:["kind","pluginAction","id"],properties:{
              kind:{const:"plugin"}, pluginAction:{type:"string",enum:["status","withdraw"]},
              id:{type:"string",pattern:"^[a-z][a-z0-9-]{0,47}$"},
            }},
            {type:"object",additionalProperties:false,required:["kind","pluginAction","id","version","name","selector","script"],properties:{
              kind:{const:"plugin"}, pluginAction:{type:"string",enum:["test","request"]},
              id:{type:"string",pattern:"^[a-z][a-z0-9-]{0,47}$"}, version:{type:"integer",minimum:1},
              name:{type:"string",minLength:1,maxLength:64}, selector:{type:"string",minLength:1,maxLength:160},
              script:{type:"string",minLength:1,maxLength:32768,description:"Pure JS function body over rows (text array), query (string). Return {lines:string[]}. No DOM or I/O."},
            }},
            {type:"object",additionalProperties:false,required:["kind","url"],properties:{kind:{const:"navigate"},url:{type:"string",minLength:1,maxLength:16384}}},
            {type:"object",additionalProperties:false,required:["kind","ref"],properties:{kind:{const:"click"},ref:{type:"string",minLength:38,maxLength:40}}},
            {type:"object",additionalProperties:false,required:["kind","ref","value"],properties:{kind:{const:"fill"},ref:{type:"string",minLength:38,maxLength:40},value:{type:"string",maxLength:4000}}},
            ...["click","move"].map(kind=>({type:"object",additionalProperties:false,required:["kind","x","y"],properties:{kind:{const:kind},x:{type:"number",minimum:0},y:{type:"number",minimum:0}}})),
            {type:"object",additionalProperties:false,required:["kind","x","y","deltaX","deltaY"],properties:{kind:{const:"scroll"},x:{type:"number",minimum:0},y:{type:"number",minimum:0},deltaX:{type:"number",minimum:-2000,maximum:2000},deltaY:{type:"number",minimum:-2000,maximum:2000}}},
            {type:"object",additionalProperties:false,required:["kind","x","y","toX","toY"],properties:{kind:{const:"drag"},x:{type:"number",minimum:0},y:{type:"number",minimum:0},toX:{type:"number",minimum:0},toY:{type:"number",minimum:0}}},
            {type:"object",additionalProperties:false,required:["kind","text"],properties:{kind:{const:"type"},text:{type:"string",minLength:1,maxLength:4000}}},
            {type:"object",additionalProperties:false,required:["kind","key","code","keyCode","modifiers"],properties:{kind:{const:"press"},key:{type:"string",minLength:1,maxLength:64},code:{type:"string",minLength:1,maxLength:64},keyCode:{type:"integer",minimum:0,maximum:255},modifiers:{type:"integer",minimum:0,maximum:15}}},
            {type:"object",additionalProperties:false,required:["kind","factor"],properties:{kind:{const:"zoom"},factor:{type:"number",minimum:0.5,maximum:3}}},
          ],
        },
      },
    },
    tags:["chujie","browser","native-browser","current-page","navigate","click","fill","scroll","keyboard","drag","zoom","触界","导航","点击","输入","滚动"],
    capabilities:{sideEffect:"network",requiresApproval:false,networkAccess:true},
    behavior:{readOnly:false,destructive:true,idempotent:false,openWorld:true},
  },
  execute: async context => {
    const result = await interactChujie(context,context.args.tabId as string,context.args.action as ChujieAction);
    if(result.outcome==="uncertain") {
      // Only Main's confirmed occurrence may be inspected. A lost reply or
      // unknown new Tab must not grant access to an assumed selected target.
      const requested=context.args.tabId;
      const tabId=typeof result.tabId==="string"&&result.tabId.length>0&&result.tabId.length<=300&&result.tabId!=="new"&&
        (requested==="new"||requested===result.tabId)?result.tabId:undefined;
      const reason=typeof result.reason==="string"&&/^[a-z_]{1,80}$/.test(result.reason)?result.reason:"unconfirmed";
      const reconciliation=tabId&&result.control!=="human"&&result.control!=="handoff"
        ? {toolId:"chujie_look",args:{mode:"page",tabId}} : undefined;
      throw Object.assign(new Error("Browser action outcome uncertain ("+reason+"). "+(reconciliation
        ? "Observe this exact tab using chujie_look "+JSON.stringify(reconciliation.args)+"; report the observed result, do not repeat the action."
        : "Target cannot be safely confirmed; do not repeat the action.")),{code:"chujie_outcome_uncertain",retryable:false,...(reconciliation?{reconciliation}:{})});
    }
    // A dispatched input is not proof of the requested value. Preserve the
    // actual receipt, but report a known mismatch as a recoverable tool error.
    const failed = result.outcome !== "dispatched" ||
      ((context.args.action as ChujieAction).kind === "fill" && result.valueConfirmed !== true);
    return {structuredContent:result,content:[{type:"text",text:JSON.stringify(result)}],...(failed ? {isError:true}: {})};
  },
};
