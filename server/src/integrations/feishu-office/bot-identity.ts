import { officePrefix } from "../wecom-office/operations.js";

export const botId = "builtin~feishu-bot";
export const botPrefix = "mcp:" + botId + ":tool:";

// Membership in this set is necessary but not sufficient. Builtin visibility
// resolves the active instance for this exact conversation on every turn.
export function sharedOfficeTool(id: string) {
  return id.startsWith(officePrefix) || id.startsWith(botPrefix);
}
