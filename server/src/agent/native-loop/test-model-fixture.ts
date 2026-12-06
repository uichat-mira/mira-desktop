import { createAssistantMessageEventStream, type AssistantMessage, type Model, type ToolCall } from "@earendil-works/pi-ai";
const model: Model<"openai-completions"> = {id:"fixture",name:"fixture",api:"openai-completions",provider:"openai",baseUrl:"https://fixture.invalid/v1",reasoning:false,input:["text"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:512};
const usage = {input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}};
type Call=ToolCall;
export const call=(id:string,name:string,args:Record<string,unknown>):Call=>({type:"toolCall",id,name,arguments:JSON.parse(JSON.stringify(args)) as ToolCall["arguments"]});
export const fixture=(turns:Array<{text?:string;calls?:Call[]}>)=> {
 let count=0;return {model,getApiKey:()=>"fixture-only",streamFn:()=> {
  const item=turns[count++];if(!item)throw Error("Unexpected fixture turn");
  const stream=createAssistantMessageEventStream();const message:AssistantMessage={role:"assistant",content:[],api:model.api,provider:model.provider,model:model.id,usage,stopReason:item.calls?.length?"toolUse":"stop",timestamp:Date.now()};
  queueMicrotask(()=>{stream.push({type:"start",partial:message});if(item.text){message.content.push({type:"text",text:""});stream.push({type:"text_start",contentIndex:0,partial:message});for(const delta of [item.text.slice(0,3),item.text.slice(3)]){(message.content[0] as {type:"text";text:string}).text+=delta;stream.push({type:"text_delta",contentIndex:0,delta,partial:message});}stream.push({type:"text_end",contentIndex:0,content:item.text,partial:message});}for(const c of item.calls??[]){const contentIndex=message.content.length;message.content.push(c);stream.push({type:"toolcall_start",contentIndex,partial:message});stream.push({type:"toolcall_end",contentIndex,toolCall:c,partial:message});}stream.push({type:"done",reason:item.calls?.length?"toolUse":"stop",message});stream.end();});return stream;
 }};
};
