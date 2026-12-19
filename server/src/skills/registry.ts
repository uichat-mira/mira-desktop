export type BuiltInSkillPackageId =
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
  bundled?: boolean;
  featured?: boolean;
  license?: string;
  runtimeCapabilities: string[];
  packageFiles: string[];
  contextIntegration: {
    status: "ready";
    mode: "progressive-disclosure";
  };
  statefulRuntime: {
    status: "deferred";
    reason: string;
    requiredContracts: string[];
  };
};

export type ListedBuiltInSkillPackageDefinition = Omit<
  BuiltInSkillPackageDefinition,
  "id"
> & {
  id: string;
};

const STATEFUL_RUNTIME_REQUIREMENTS = [
  "SkillDefinition version binding",
  "SkillInstance state/stage",
  "Evidence-driven reducer",
  "stage-specific tool constraints",
  "completion criteria evaluation",
] as const;

const progressiveContextIntegration = () => ({
  status: "ready" as const,
  mode: "progressive-disclosure" as const,
});

const deferredStatefulRuntime = () => ({
  status: "deferred" as const,
  reason:
    "Basic SkillContext is available now; optional Stateful Skill Runtime is deferred until a real business workflow needs lifecycle/state/reducer contracts.",
  requiredContracts: [...STATEFUL_RUNTIME_REQUIREMENTS],
});

/**
 * Built-in Skill packages are context/distribution packages, not Tool aliases.
 *
 * A package may contain SKILL.md, references and runtime dependency metadata.
 * The basic Skill system may discover a package, match one primary Skill and
 * inject its semantic context progressively without creating SkillInstance.
 *
 * SkillContext injection never registers or expands Harness toolExposure.
 * Execution capabilities are reconciled independently from environment/runtime
 * readiness; optional Stateful Skill Runtime remains a separate higher-level
 * contract for workflows that truly need lifecycle/state/reducers.
 */
const BUILT_IN_SKILL_PACKAGES: BuiltInSkillPackageDefinition[] = [
  {
    id: "github-collaboration",
    version: "0.1.0",
    name: "GitHub 协作",
    source: MIRA_LAB_SKILL_SOURCE,
    category: "开发协作",
    description:
      "读取已授权 GitHub 项目的状态、Issue、Pull Request 和 Actions，并在 Harness 审批边界内推进远程协作。",
    bundled: true,
    runtimeCapabilities: [],
    packageFiles: [
      "SKILL.md",
      "references/project-pulse.md",
      "references/issue-stewardship.md",
      "references/pr-review.md",
      "references/actions-triage.md",
      "references/delivery-flow.md",
    ],
    contextIntegration: progressiveContextIntegration(),
    statefulRuntime: deferredStatefulRuntime(),
  },
  {
    id: "wechat-article-layout",
    version: "0.1.0",
    name: "微信公众号文章排版",
    source: MIRA_LAB_SKILL_SOURCE,
    category: "内容创作",
    description:
      "把 URL、Markdown 或正文排版成微信公众号编辑器可直接粘贴的 HTML，并通过通用终端执行无第三方依赖的 Python 生成器。",
    bundled: true,
    runtimeCapabilities: [],
    packageFiles: [
      "SKILL.md",
      "references/dark-mode-mapping.md",
      "scripts/build_wechat_html.py",
    ],
    contextIntegration: progressiveContextIntegration(),
    statefulRuntime: deferredStatefulRuntime(),
  },
];

export const listBuiltInSkillPackages = (): ListedBuiltInSkillPackageDefinition[] =>
  BUILT_IN_SKILL_PACKAGES.map((definition) => ({
    ...definition,
    id: definition.id,
    runtimeCapabilities: [...definition.runtimeCapabilities],
    packageFiles: [...definition.packageFiles],
    contextIntegration: { ...definition.contextIntegration },
    statefulRuntime: {
      ...definition.statefulRuntime,
      requiredContracts: [...definition.statefulRuntime.requiredContracts],
    },
  }));

export const getBuiltInSkillPackage = (id: string) =>
  listBuiltInSkillPackages().find((definition) => definition.id === id) ?? null;
