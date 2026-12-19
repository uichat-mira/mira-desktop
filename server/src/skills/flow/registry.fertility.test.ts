import { describe, expect, it } from "vitest";
import {
  getSkillConversationFlowRuntime,
  getSkillDirectiveHandoffRuntime,
  listSkillConversationFlowRuntimes,
} from "./registry.js";

describe("fertility assessment runtime registry", () => {
  it("blocks new assessment and report handoff while the business implementation is retained", () => {
    expect(getSkillConversationFlowRuntime("fertility-assessment")).toBeNull();
    expect(getSkillConversationFlowRuntime("fertility-report")).toBeNull();
    expect(getSkillDirectiveHandoffRuntime("fertility-report")).toBeNull();
    expect(listSkillConversationFlowRuntimes()).toEqual([]);
  });
});
