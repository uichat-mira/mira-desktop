import { type Harness, type ConversationId, type Cursor, AssistantEntry, ToolResultEntry, CompactionEntry, UsageDoc } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { readNativeEntries } from "./session";

/** Report only native committed usage, retaining unknown/partial coverage.
 * A zero counter or missing receipt is not proof of zero billed tokens. */
export async function nativeRunAccounting(harness:Harness,context:Context) {
  const conversations=await harness.commit(async tx=>{
    const ids:ConversationId[]=[];let cursor:Cursor|undefined;
    do{const page=await tx.scanConversations({},128,cursor);ids.push(...page.items.map(c=>c.id));cursor=page.next;}while(cursor!==undefined);
    return ids;
  },context);
  const perConversation=[];
  for(const id of conversations){
    const entries=await harness.commit(tx=>readNativeEntries(tx,id),context);
    const responses=entries.filter(AssistantEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="assistant"?[{
      entryId:e.id,taskId:e.byTaskId??null,provider:m.provider,model:m.model,stopReason:m.stopReason,
      reportedTokens:m.usage.totalTokens>0?m.usage.totalTokens:null,
    }]:[]));
    const calls=entries.filter(ToolResultEntry.is).flatMap(e=>(e.model??[]).flatMap(m=>m.role==="toolResult"?[{
      entryId:e.id,taskId:e.byTaskId??null,callId:m.toolCallId,toolId:m.toolName,isError:m.isError,
      invocationId:(m.details as {invocationId?:string}|undefined)?.invocationId??null,
      status:(m.details as {status?:string}|undefined)?.status??null,
      attempted:typeof (m.details as {invocationId?:string}|undefined)?.invocationId==="string",
      executed:(m.details as {status?:string}|undefined)?.status==="completed",
      // Aborted native result does not prove the external operation never ran.
      effectsUncertain:m.toolName!=="delegate_task"&&e.data.diagnostics.some(d=>d.code==="aborted"||d.code==="interrupted"||d.code==="restart_limit"),
      diagnostics:e.data.diagnostics.map(d=>d.code??"unknown"),
    }]:[]));
    perConversation.push({conversationId:id,responses,calls,compactionEntries:entries.filter(CompactionEntry.is).length,usage:await harness.snapshot(UsageDoc,id,context)??{models:{},tools:{}}});
  }
  const committedResponses=perConversation.reduce((n,c)=>n+c.responses.length,0);
  const unknownResponses=perConversation.reduce((n,c)=>n+c.responses.filter(r=>r.reportedTokens===null||r.stopReason==="aborted"||r.stopReason==="error").length,0);
  return {perConversation,committedResponses,unknownResponses,effectsUncertain:perConversation.some(c=>c.calls.some(x=>x.effectsUncertain)),
    compactionEntries:perConversation.reduce((n,c)=>n+c.compactionEntries,0),compactionRequestCount:"not-reported-by-native-usage" as const,scope:"native-runtime-only" as const,preparationUsage:"not-in-native-ledger" as const};
}
