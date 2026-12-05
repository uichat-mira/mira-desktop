import { test, expect } from "vitest";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import { toAgentExecutionNode } from "../trace";
import { createNativeEventProjector,type NativeMainAgentEvent } from "./events";

test("only allowlisted Child activity is projected in Parent order",async()=>{
  const events:NativeMainAgentEvent[]=[];
  const p=createNativeEventProjector({runId:"parent",agentId:"main",emit:e=>{events.push(e);}});
  const child=(runId:string,seq:number,type:string,childRunId="child")=>toAgentExecutionNode({runId,nodeId:"child-event",nodeType:"tool",phase:"done",label:"PRIVATE TITLE",details:{subAgentTraceEvent:true,subAgentRunId:childRunId,subAgentSeq:seq,subAgentEventType:type,traceDetails:{toolId:"read",toolCallId:"r1",args:"PRIVATE ARGS",error:"PRIVATE ERROR",workingState:"PRIVATE STATE"}}});
  await p.onChildActivity("parent-call",child("parent",1,"subagent.started"));
  await p.onChildActivity("parent-call",child("parent",2,"working_state.updated"));
  await p.onChildActivity("parent-call",child("parent",3,"tool.started"));
  await p.onChildActivity("parent-call",child("parent",3,"tool.started"));
  await p.onChildActivity("parent-call",child("foreign",4,"tool.completed"));
  await p.onChildActivity("parent-call",child("parent",4,"tool.completed"));
  await p.onChildActivity("second-call",child("parent",1,"subagent.started","child-2"));
  await p.onOutcome("completed");
  expect(events.map(e=>e.sequence)).toEqual([1,2,3,4,5]);
  expect(events.filter(e=>e.type==="child_activity").map(e=>[e.parentCallId,e.childRunId,e.childSequence,e.childEventType])).toEqual([["parent-call","child",1,"subagent.started"],["parent-call","child",3,"tool.started"],["parent-call","child",4,"tool.completed"],["second-call","child-2",1,"subagent.started"]]);
  expect(JSON.stringify(events)).not.toContain("PRIVATE");
});
test("think tag spanning blocks is not public and final delivery identifies its message",async()=>{
  const events:NativeMainAgentEvent[]=[];
  const p=createNativeEventProjector({runId:"run",agentId:"main",emit:e=>{events.push(e);}});
  const ev=(e:unknown)=>p.onAgentEvent(e as AgentEvent);
  await ev({type:"turn_start"});
  await ev({type:"message_start",message:{role:"assistant"}});
  await ev({type:"message_update",assistantMessageEvent:{type:"text_delta",contentIndex:0,delta:"Public <thi"}});
  await ev({type:"message_update",assistantMessageEvent:{type:"text_end",contentIndex:0}});
  await ev({type:"message_update",assistantMessageEvent:{type:"text_delta",contentIndex:1,delta:"nk>PRIVATE</th"}});
  await ev({type:"message_update",assistantMessageEvent:{type:"text_delta",contentIndex:2,delta:"ink> answer."}});
  await ev({type:"message_end",message:{role:"assistant",content:[],usage:{input:1,output:1,totalTokens:2}}});
  await p.onCompletion(undefined,"delivered");
  expect(events.filter(e=>e.type==="text_delta").map(e=>e.delta).join("")).toBe("Public  answer.");
  const delivery=events.find(e=>e.type==="completion");
  const end=events.find(e=>e.type==="message_end");
  expect(delivery).toMatchObject({messageId:end?.type==="message_end"?end.messageId:undefined});
});
