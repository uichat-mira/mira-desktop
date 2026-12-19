import { test, expect } from "vitest";
import { assertDurableHostRuntime } from "../runtime-selection";

test("Host accepts only Durable across environment modes",()=>{
  for(const NODE_ENV of ["test","development","production",undefined]){
    expect(()=>assertDurableHostRuntime({NODE_ENV})).not.toThrow();
    expect(()=>assertDurableHostRuntime({NODE_ENV,MIRA_AGENT_RUNTIME:" durable "})).not.toThrow();
    for(const value of ["pi_loop","langgraph","durabl","", "  "])expect(()=>assertDurableHostRuntime({NODE_ENV,MIRA_AGENT_RUNTIME:value})).toThrow(/Invalid MIRA_AGENT_RUNTIME/);
  }
});
