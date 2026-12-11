import type { ToolImplementation } from "../core/definitions.js";
import { interactChujie, type ChujieAction } from "@/services/chujie-observation.service.js";

export const chujieActTool: ToolImplementation = {
  definition: {
    id: "chujie_act",
    title: "Chujie Browser Interact",
    description: "Navigate a live native Chujie Browser tab to an explicit HTTP(S) URL. Use its opaque tabId from chujie_look tabs, or tabId='new' to create a background Tab in this Thread. Element actions are unavailable until the native DevTools replacement is verified. If human_control or control_changed, ask the user to give the same Tab back; do not bypass using another browser. If navigation is uncertain, observe the same Tab before deciding whether to retry. Only act within the user's task.",
    domain: "browser_action", source: "internal", mode: "sync",
    inputSchema: {
      type:"object", additionalProperties:false, required:["tabId","action"],
      properties:{
        tabId:{type:"string",minLength:1,maxLength:300,description:"Live opaque Tab ID from chujie_look tabs, or new for background navigation."},
        action:{
          type:"object",additionalProperties:false,required:["kind","url"],properties:{kind:{const:"navigate"},url:{type:"string",minLength:1,maxLength:16384}},
        },
      },
    },
    tags:["chujie","browser","native-browser","current-page","navigate","触界","导航"],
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
    const failed = result.outcome !== "dispatched";
    return {structuredContent:result,content:[{type:"text",text:JSON.stringify(result)}],...(failed ? {isError:true}: {})};
  },
};
