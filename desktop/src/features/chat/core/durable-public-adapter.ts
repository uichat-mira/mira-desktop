import {
  createPublicMessageProjection,
  detachPublicMessageProjection,
  parseDurablePublicFrame,
  publicMessageParts,
  reducePublicFrame,
  type PublicRunOwner,
} from "@ui-chat-mira/core/durable-events";
import type { ChatRunEvent } from "@/shared/uchat/core";

/** One explicit candidate message/run, bound to the authenticated owner.
 * Reuse the existing message:replace event; no second chat runtime.
 * Transport reattachment retains this adapter or starts from a new snapshot. */
export function createDurablePublicAdapter(owner:PublicRunOwner){
  let state=createPublicMessageProjection(owner);
  return {
    accept(payload:unknown):ChatRunEvent[]{
      if(!payload||typeof payload!=="object"||!("type" in payload)||payload.type!=="data-durable-public"||!("data" in payload))return [];
      const frame=parseDurablePublicFrame(payload.data);
      if(!frame)return [];
      const next=reducePublicFrame(state,frame);
      if(next===state)return [];
      state=next;
      // The transport lifecycle (including a real cancellation acknowledgement)
      // must consume the governed outcome separately. A native settlement or
      // a transport EOF is not equivalent to a successful message finish.
      return [{type:"message:replace",parts:publicMessageParts(state)}];
    },
    detach(){state=detachPublicMessageProjection(state);},
    committedParts:()=>publicMessageParts(state,true),
    connection:()=>state.connection,
    outcome:()=>state.items.find(item=>item.kind==="run_outcome"),
  };
}
