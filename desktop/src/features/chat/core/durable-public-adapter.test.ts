import { expect, test } from "vitest";
import { createDurablePublicAdapter } from "./durable-public-adapter";
import { normalizeMessageParts } from "./protocol";
import type { DurablePublicFrame, PublicActivity } from "@ui-chat-mira/core/durable-events";

const owner={userId:7,threadId:"thread-a",runId:"run-a"};
const header={...owner,version:1 as const,streamId:"stream-a"};
const before={id:"entry:3:0",kind:"text",conversationId:1,entryId:3,taskId:2,block:0,text:"Checking. ",committed:true} satisfies PublicActivity;
const tool={id:"tool:4",kind:"tool",conversationId:1,taskId:4,callId:"call-a",toolId:"read",status:"running"} satisfies PublicActivity;
const done={...tool,status:"completed",entryId:8} satisfies PublicActivity;
const partial={id:"partial:1:9:1:0",kind:"text",conversationId:1,taskId:9,attempt:1,block:0,text:"Fin",committed:false} satisfies PublicActivity;
const final={...before,id:"entry:10:0",entryId:10,taskId:9,text:"Finished."};
const outcome={id:"outcome:run-a",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:10,effectsUncertain:false} satisfies PublicActivity;
const packet=(frame:DurablePublicFrame)=>JSON.parse(JSON.stringify({type:"data-durable-public",data:frame}));
const snapshot={...header,kind:"snapshot",items:[before,tool]} satisfies DurablePublicFrame;
const revision={...header,kind:"commit",seq:12,operations:[{op:"upsert",item:done},{op:"upsert",item:partial}]} satisfies DurablePublicFrame;

test("candidate adapter consumes owned replacement snapshots, not append-only text deltas",()=>{
  const adapter=createDurablePublicAdapter(owner);
  expect(adapter.accept(packet(snapshot))).toHaveLength(1);
  const first=adapter.accept(packet(revision));
  expect(first).toEqual([{type:"message:replace",parts:[
    {type:"text",id:before.id,text:before.text},
    {type:"data",name:"durable-activity",value:done},
    {type:"text",id:partial.id,text:partial.text},
  ]}]);
  expect(adapter.committedParts()).toHaveLength(2);
  expect(adapter.accept(packet(revision))).toEqual([]);
  expect(adapter.accept(packet({...revision,seq:11}))).toEqual([]);
  expect(adapter.accept(packet({...revision,seq:13,userId:8}))).toEqual([]);
  expect(adapter.accept(packet({...revision,seq:13,threadId:"thread-b"}))).toEqual([]);
  expect(adapter.accept(packet({...revision,seq:13,runId:"run-b"}))).toEqual([]);
  adapter.detach();
  expect(adapter.connection()).toBe("disconnected");
  expect(adapter.accept(packet({...revision,seq:14}))).toEqual([]);
  expect(adapter.accept(packet({...header,streamId:"stream-b",kind:"snapshot",items:[before,done,final]}))).toHaveLength(1);
  expect(adapter.accept(packet({...header,kind:"snapshot",items:[]}))).toEqual([]);
  expect(adapter.accept(packet({...header,streamId:"stream-b",kind:"terminal",item:outcome}))).toHaveLength(1);
  expect(adapter.outcome()).toEqual(outcome);
  const parts=adapter.committedParts();
  expect(parts.filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking. ","Finished."]);
  expect(parts.filter(p=>p.type==="data").map(p=>p.value.id)).toEqual([done.id,outcome.id]);
  const hydrated=normalizeMessageParts({
    id:"assistant-a",threadId:owner.threadId,role:"assistant",content:"Checking. Finished.",parts,
    metadata:{},createdAt:"2026-12-07T00:00:00Z",
  });
  expect(hydrated).toEqual(parts);
  expect(adapter.accept(packet({...header,streamId:"stream-b",kind:"terminal",item:outcome}))).toEqual([]);
});

test("candidate adapter rejects malformed frames and fields outside the public contract",()=>{
  const adapter=createDurablePublicAdapter(owner);
  expect(adapter.accept({type:"text-delta",delta:"legacy"})).toEqual([]);
  expect(adapter.accept({type:"data-durable-public",data:{...snapshot,items:[{...tool,unexpected:"not public"}]}})).toEqual([]);
  expect(adapter.accept({type:"data-durable-public",data:{...snapshot,items:[{...before,committed:"true"}]}})).toEqual([]);
  expect(adapter.accept(packet(snapshot))).toHaveLength(1);
  expect(adapter.accept({type:"data-durable-public",data:{...revision,operations:[{op:"bad",item:partial}]}})).toEqual([]);
  expect(adapter.accept(packet(revision))).toHaveLength(1);
});

test("terminal replacement removes uncommitted text and retains the actual cancellation outcome",()=>{
  const adapter=createDurablePublicAdapter(owner);
  adapter.accept(packet(snapshot));adapter.accept(packet(revision));
  const cancelled={...outcome,status:"cancelled" as const,answerEntryId:undefined};
  const events=adapter.accept(packet({...header,kind:"terminal",item:cancelled}));
  expect(events.map(e=>e.type)).toEqual(["message:replace"]);
  expect(adapter.outcome()?.status).toBe("cancelled");
  expect(adapter.committedParts().filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking. "]);
});

test("native live revisions remain ephemeral, preserve stored ordering and cannot alter committed receipts",()=>{
  const adapter=createDurablePublicAdapter(owner);
  adapter.accept(packet(snapshot));
  const generation={id:"generation:1:9:1",kind:"generation",conversationId:1,taskId:9,attempt:1,status:"generating"} satisfies PublicActivity;
  const live={...header,kind:"live",operations:[{op:"upsert",item:generation},{op:"upsert",item:partial}]} satisfies DurablePublicFrame;
  expect(adapter.accept(packet(live))).toHaveLength(1);
  expect(adapter.committedParts()).toEqual([{type:"text",id:before.id,text:before.text},{type:"data",name:"durable-activity",value:tool}]);
  expect(adapter.accept(packet({...live,operations:[{op:"remove",id:tool.id}]}))).toEqual([]);
  expect(adapter.accept(packet({...live,operations:[{op:"upsert",item:{...before,text:"overwrite"}}]}))).toEqual([]);
  expect(adapter.accept(packet({...live,operations:[{op:"upsert",item:{...partial,parentConversationId:2}}]}))).toEqual([]);
  expect(adapter.accept(packet({...live,operations:[{op:"upsert",item:{...generation,reasoning:"private"}} as never]}))).toEqual([]);
  expect(adapter.accept(packet({...revision,seq:1,operations:[{op:"upsert",item:done}]}))).toHaveLength(1);
  const settled={...header,kind:"commit",seq:2,operations:[{op:"remove",id:partial.id},{op:"remove",id:generation.id},{op:"upsert",item:final}]} satisfies DurablePublicFrame;
  expect(adapter.accept(packet(settled))).toHaveLength(1);
  expect(adapter.accept(packet({...header,kind:"terminal",item:outcome}))).toHaveLength(1);
  expect(adapter.accept(packet(live))).toEqual([]);
  expect(adapter.committedParts().filter(p=>p.type==="text").map(p=>p.text)).toEqual(["Checking. ","Finished."]);
});

test("terminal duration survives owned snapshots and rejects invalid or private timing",()=>{
  const adapter=createDurablePublicAdapter(owner);
  adapter.accept(packet(snapshot));
  const terminal={...header,kind:"terminal",item:{...outcome,elapsedMs:38123}} satisfies DurablePublicFrame;
  expect(adapter.accept(packet({...terminal,item:{...terminal.item,elapsedMs:-1}}))).toEqual([]);
  expect(adapter.accept(packet({...terminal,item:{...terminal.item,elapsedMs:1.5}}))).toEqual([]);
  expect(adapter.accept(packet({...terminal,item:{...terminal.item,privateTrace:"no"} as never}))).toEqual([]);
  adapter.detach();
  adapter.accept(packet({...snapshot,streamId:"next"}));
  expect(adapter.accept(packet({...terminal,streamId:"next"}))).toHaveLength(1);
  expect(adapter.committedParts().at(-1)).toEqual({type:"data",name:"durable-activity",value:terminal.item});
});
