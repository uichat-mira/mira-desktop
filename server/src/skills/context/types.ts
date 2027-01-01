export type SkillPackageOrigin = "built-in" | "user" | "external";

export type SkillManifest = {
  id: string;
  name: string;
  description: string;
  version: string;
  entry: string;
  origin: SkillPackageOrigin;
  source?: string;
  category?: string;
  license?: string;
  runtimeRequirements?: string[];
  featured?: boolean;
  invocation: "automatic" | "explicit" | "unavailable";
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
