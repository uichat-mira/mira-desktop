import bundledFiles from "./bundled-files.json";

export type BuiltInSkillPackageId =
  | "chujie-plugin"
  | "github-collaboration"
  | "wechat-article-layout";

export const MIRA_LAB_SKILL_SOURCE = "Mira Lab";

export type BuiltInSkillPackageDefinition = {
  id: BuiltInSkillPackageId;
  version: string;
  name: string;
  source: string;
  category: string;
  description: string;
  runtimeCapabilities: string[];
  packageFiles: string[];
};

// Only registered packages support the original flat system layout.
// Canonical packages declare their metadata directly in SKILL.md.
const BUILT_IN_SKILL_PACKAGES: BuiltInSkillPackageDefinition[] = [
  {
    id: "chujie-plugin",
    version: "1.0.0",
    name: "触界插件开发",
    source: MIRA_LAB_SKILL_SOURCE,
    category: "开发协作",
    description: "在当前触界网页制作、试跑和修订站点插件，提交用户核对。",
    runtimeCapabilities: ["chujie_look", "chujie_act"],
    packageFiles: bundledFiles["development/chujie-plugin"],
  },
  {
    id: "github-collaboration",
    version: "0.1.0",
    name: "GitHub 协作",
    source: MIRA_LAB_SKILL_SOURCE,
    category: "开发协作",
    description:
      "读取已授权 GitHub 项目的状态、Issue、Pull Request 和 Actions，并在 Harness 审批边界内推进远程协作。",
    runtimeCapabilities: [],
    packageFiles: bundledFiles["development/github-collaboration"],
  },
  {
    id: "wechat-article-layout",
    version: "0.1.0",
    name: "微信公众号文章排版",
    source: MIRA_LAB_SKILL_SOURCE,
    category: "内容创作",
    description:
      "把 URL、Markdown 或正文排版成微信公众号编辑器可直接粘贴的 HTML，并通过通用终端执行无第三方依赖的 Python 生成器。",
    runtimeCapabilities: [],
    packageFiles: bundledFiles["content/wechat-article-layout"],
  },
];

export const getBuiltInSkillPackage = (id: string) =>
  BUILT_IN_SKILL_PACKAGES.find(definition => definition.id === id) ?? null;
