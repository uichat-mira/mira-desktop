import path from "node:path";
import { runtimeDirectory, wenshuSkills } from "@ui-chat-mira/wenshu";

import type { ConnectorPackage } from "../mcp/connector-packages.js";

export const wenshuPackage = {
  id: "builtin~wenshu",
  directory: path.join(runtimeDirectory, "skills"),
  requiredTool: "wenshu_guide",
  skills: wenshuSkills,
} as const satisfies ConnectorPackage;
