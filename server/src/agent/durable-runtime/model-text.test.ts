import { expect, it } from "vitest";
import { modelThinking } from "./model-text";

it("separates typed thinking from signatures, redacted blocks, calls and answers",()=>{
  expect(modelThinking({content:[
    {type:"thinking",thinking:"先核对",thinkingSignature:"opaque"},
    {type:"thinking",thinking:"hidden",redacted:true},
    {type:"toolCall",name:"read",id:"1",arguments:{path:"private"}},
    {type:"text",text:"答案"},
  ]},true)).toBe("先核对");
});
it("handles split opening and closing tags during streaming",()=>{
  const content=["<thi","nk>正在查</th","ink>正文<think>复核</think>"].map(text=>({type:"text" as const,text}));
  expect(modelThinking({content:content.slice(0,2)},false)).toBe("正在查");
  expect(modelThinking({content},true)).toBe("正在查复核");
});
it("redacts credentials split across blocks and holds incomplete live tokens",()=>{
  const content=[{type:"thinking" as const,thinking:"查 sk-"}, {type:"thinking" as const,thinking:"example123"}];
  expect(modelThinking({content},false)).toBe("查 ");
  expect(modelThinking({content},true)).toBe("查 [REDACTED]");
});
