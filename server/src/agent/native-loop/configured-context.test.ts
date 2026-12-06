import {expect,test} from "vitest";
import {fixture} from "./test-model-fixture";
import {projectConfiguredNativeContext} from "./configured-context";

test("canonical role/memory/history are retained, execution-only directives are not sent to Main",()=>{
 const model=fixture([]).model;
 const context=projectConfiguredNativeContext({requestContextMessages:[
  {role:"system",content:"You are Mira."},
  {role:"system",content:"User prefers concise replies."},
  {role:"system",content:"PRIVATE LEGACY EXECUTION DIRECTIVE",requestContextScope:"agent-execution"},
 ],messages:[{role:"user",content:"My project is called Alpha."},{role:"assistant",content:"Noted."},{role:"user",content:"What is its name?"}]},model);
 expect(context.systemPrompt).toBe("You are Mira.\n\nUser prefers concise replies.");
 expect(context.history).toMatchObject([{role:"user",content:"My project is called Alpha."},{role:"assistant",content:[{type:"text",text:"Noted."}]}]);
 expect(context.prompt).toBe("What is its name?");
 expect(JSON.stringify(context)).not.toContain("PRIVATE LEGACY");
});
test("native text-only candidate explicitly rejects unsupported attachments",()=>{
 expect(()=>projectConfiguredNativeContext({messages:[{role:"user",content:"Describe this",parts:[{type:"image",image:"data:image/png;base64,AA=="}]}]},fixture([]).model)).toThrow(/multimodal/);
});
test("current turn is not silently truncated to fit model budget",()=>{
 expect(()=>projectConfiguredNativeContext({messages:[{role:"user",content:"word ".repeat(2000)}]}, {...fixture([]).model,contextWindow:512,maxTokens:256})).toThrow(/exceeds/);
});
