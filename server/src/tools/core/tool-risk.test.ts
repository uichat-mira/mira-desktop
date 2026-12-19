import { describe, expect, test } from "vitest";
import { assessToolRisk, coversToolRisk, TOOL_APPROVAL_THRESHOLDS } from "@ui-chat-mira/core/tool-risk";
describe("declared risk contract",()=>{
  test("all 81 combinations match Mobile semantics without source-based classification",()=>{
    const values=[undefined,true,false];
    for(const readOnlyHint of values) for(const destructiveHint of values) for(const idempotentHint of values) for(const openWorldHint of values){
      const hints=Object.fromEntries(Object.entries({readOnlyHint,destructiveHint,idempotentHint,openWorldHint}).filter(([,v])=>v!==undefined));
      const expected=readOnlyHint===true?"low":readOnlyHint!==false?"unknown":destructiveHint===true||openWorldHint===true?"high":destructiveHint===false&&openWorldHint===false?"medium":"unknown";
      expect(assessToolRisk(hints)).toBe(expected);
    }
    expect(assessToolRisk({readOnlyHint:true,openWorldHint:"false"})).toBe("unknown");
    expect(assessToolRisk(undefined)).toBe("unknown");
    for(const threshold of TOOL_APPROVAL_THRESHOLDS) {
      expect(coversToolRisk(threshold,"unknown")).toBe(false);
      for(const risk of ["low","medium","high"] as const) expect(coversToolRisk(threshold,risk)).toBe(TOOL_APPROVAL_THRESHOLDS.indexOf(threshold)>=TOOL_APPROVAL_THRESHOLDS.indexOf(risk));
    }
  });
});
