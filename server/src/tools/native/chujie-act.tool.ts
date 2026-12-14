import type { ToolImplementation } from "../core/definitions.js";
import { interactChujie, type ChujieAction } from "@/services/chujie-observation.service.js";

export const chujieActTool: ToolImplementation = {
  definition: {
    id: "chujie_act",
    title: "Chujie Browser Interact",
    description: "Operate a live native Chujie Browser tab. Navigate to an explicit HTTP(S) URL; a dispatched result with loading=true does not guarantee the destination is ready; observe the same Tab again rather than replaying navigation; requestedUrl is the destination and url may still be the previous page. Click or fill an element using its latest snapshot ref; scroll using the latest snapshotId and CSS-pixel offsets. Each action consumes the snapshot. Use the opaque tabId from chujie_look tabs, or tabId='new' only with navigate to create a background Tab. Password/file input and arbitrary JavaScript are not supported. If human_control or control_changed, ask the user to give the same Tab back; do not bypass using another browser. A background click may return popupRequests: the native popup was denied, not opened. For an ordinary HTTP(S) link, navigate to its returned URL using tabId='new' if appropriate; POST/opener-dependent popups are not supported. For fill, only valueConfirmed=true confirms the requested value; if false or missing, inspect the same Tab before deciding what to do. Observe fresh state after a failure; never blindly replay an uncertain action. Only act within the user's task.",
    domain: "browser_action", source: "internal", mode: "sync",
    inputSchema: {
      type:"object", additionalProperties:false, required:["tabId","action"],
      properties:{
        tabId:{type:"string",minLength:1,maxLength:300,description:"Live opaque Tab ID from chujie_look tabs, or new for background navigation."},
        action:{
          oneOf:[
            {type:"object",additionalProperties:false,required:["kind","url"],properties:{kind:{const:"navigate"},url:{type:"string",minLength:1,maxLength:16384}}},
            {type:"object",additionalProperties:false,required:["kind","ref"],properties:{kind:{const:"click"},ref:{type:"string",minLength:38,maxLength:40}}},
            {type:"object",additionalProperties:false,required:["kind","ref","value"],properties:{kind:{const:"fill"},ref:{type:"string",minLength:38,maxLength:40},value:{type:"string",maxLength:4000}}},
            {type:"object",additionalProperties:false,required:["kind","snapshotId","x","y"],properties:{kind:{const:"scroll"},snapshotId:{type:"string",minLength:36,maxLength:36},x:{type:"integer",minimum:-2000,maximum:2000},y:{type:"integer",minimum:-2000,maximum:2000}}},
          ],
        },
      },
    },
    tags:["chujie","browser","native-browser","current-page","navigate","click","fill","scroll","触界","导航","点击","输入","滚动"],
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
