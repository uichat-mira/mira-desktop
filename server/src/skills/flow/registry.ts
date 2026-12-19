import type {
  SkillConversationFlowRuntime,
  SkillDirectiveHandoffRuntime,
} from "./types.js";

// AGT-091.2-A: no active stateful business Skill is registered. The
// fertility assessment/report implementations remain intact for later work.
const conversationFlowRuntimes = new Map<string, SkillConversationFlowRuntime>();
const directiveHandoffRuntimes = new Map<string, SkillDirectiveHandoffRuntime>();

export const getSkillConversationFlowRuntime = (skillId: string) =>
  conversationFlowRuntimes.get(skillId) ?? null;

export const getSkillDirectiveHandoffRuntime = (skillId: string) =>
  directiveHandoffRuntimes.get(skillId) ?? null;

export const listSkillConversationFlowRuntimes = () => [
  ...conversationFlowRuntimes.values(),
];
