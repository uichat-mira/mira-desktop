import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ConnectorPackage } from "../../mcp/connector-packages.ts";

declare const __FEISHU_OFFICE_BUNDLED__: boolean;
const directory = typeof __FEISHU_OFFICE_BUNDLED__ !== "undefined"
  ? path.join(__dirname, "feishu-office", "skills")
  : fileURLToPath(new URL("./skills/", import.meta.url));

export const feishuOfficePackage: ConnectorPackage = {
  id: "builtin~feishu-office", directory, requiredTool: "feishu_base_records_query",
  skills: [
    { name: "lark-base", file: path.join(directory, "lark-base/SKILL.md"), requiredTool: "feishu_base_records_query" },
    { name: "lark-doc", file: path.join(directory, "lark-doc/SKILL.md"), requiredTool: "feishu_doc_get" },
  ],
};

const botDirectory = typeof __FEISHU_OFFICE_BUNDLED__ !== "undefined"
  ? path.join(__dirname, "feishu-bot", "skills")
  : fileURLToPath(new URL("./bot-skills/", import.meta.url));

export const feishuBotPackage: ConnectorPackage = {
  id: "builtin~feishu-bot", directory: botDirectory, requiredTool: "feishu_bot_search",
  skills: [{ name: "lark-bot", file: path.join(botDirectory, "lark-bot/SKILL.md") }],
};

// Official lark-cli embedded Skills (staged from `lark-cli skills list/read`,
// MIT). The two host-adapted skills above (lark-base, lark-doc) keep their
// Mira-specific boundaries; every other official skill is disclosed on demand
// through the same connector-skill mechanism once either identity's office
// tool family is eligible.
const officialDirectory = typeof __FEISHU_OFFICE_BUNDLED__ !== "undefined"
  ? path.join(__dirname, "feishu-official-skills", "skills")
  : fileURLToPath(new URL("./official-skills/", import.meta.url));

function officialSkillNames(): string[] {
  try {
    return fs.readdirSync(officialDirectory, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && fs.existsSync(path.join(officialDirectory, entry.name, "SKILL.md")))
      .map(entry => entry.name).sort((a, b) => a.localeCompare(b));
  } catch { return []; }
}

export const feishuOfficialSkillsPackage: ConnectorPackage = {
  id: "builtin~feishu-official-skills",
  directory: officialDirectory,
  requiredTool: "feishu_office_search",
  requiredTools: [
    "mcp:builtin~feishu-office:tool:feishu_office_search",
    "mcp:builtin~feishu-bot:tool:feishu_bot_search",
  ],
  skills: officialSkillNames().map(name => ({ name, file: path.join(officialDirectory, name, "SKILL.md") })),
};
