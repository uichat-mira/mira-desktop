export type SkillExecutionContextMode = "inline" | "fork";
export type SkillPackageOrigin = "built-in" | "user" | "external";

/**
 * Declarative execution requirements carried by a Skill package.
 *
 * This is not a permission grant. `allowedTools` and `runtimeBindings` describe
 * what the Skill expects; the subAgent runtime still reconciles them against
 * the currently registered Harness capabilities, runtime availability, Policy,
 * approval and workspace boundaries.
 */
export type SkillExecutionManifest = {
  context: SkillExecutionContextMode;
  /** Optional named execution profile. Runtime always normalizes the actual
   * worker to one product-level subAgent for the active Skill. */
  agent?: string;
  allowedTools: string[];
  runtimeBindings: string[];
  workspaceBound?: boolean;
};

export type SkillManifest = {
  id: string;
  name: string;
  description: string;
  version: string;
  entry: string;
  /** Optional only for legacy in-memory fixtures; scanner output always sets it. */
  origin?: SkillPackageOrigin;
  source?: string;
  category?: string;
  license?: string;
  disableModelInvocation?: boolean;
  runtimeRequirements?: string[];
  featured?: boolean;
  invocation?: "automatic" | "explicit" | "unavailable";
  /** Optional only for legacy in-memory fixtures; scanner output always sets it. */
  execution?: SkillExecutionManifest;
};

export type SkillResourceKind = "reference" | "template" | "example" | "script";

export type SkillResource = {
  uri: string;
  skillId: string;
  name: string;
  kind: SkillResourceKind;
  description?: string;
};

export type LoadedSkillResource = SkillResource & {
  content: string;
};
