import { client, del, get, post, put } from "@/shared/lib/request";

const SKILLS_ROUTE = "/skills";

export type SkillPackageOrigin = "built-in" | "user" | "external";
export type SkillRuntimeStatus =
  | "not-required"
  | "not-installed"
  | "available"
  | "broken"
  | "unknown";

export type SkillRuntimeDisplay = {
  requirements: string[];
  status: SkillRuntimeStatus;
  missing?: string[];
  error?: string;
};

export type SkillCatalogItem = {
  invocation: "automatic" | "explicit" | "unavailable";
  id: string;
  version: string;
  name: string;
  source: string;
  category: string;
  description: string;
  origin: SkillPackageOrigin;
  featured: boolean;
  license?: string;
  runtimeRequirements: string[];
  runtime: SkillRuntimeDisplay;
};

export type SkillFileKind =
  | "entry"
  | "reference"
  | "template"
  | "example"
  | "script"
  | "runtime"
  | "license"
  | "other";

export type SkillFileDescriptor = {
  path: string;
  name: string;
  kind: SkillFileKind;
  extension: string;
  mimeType: string;
  size: number | null;
  previewable: boolean;
  contentAvailable: boolean;
  declaredOnly: boolean;
};

export type SkillDetail = SkillCatalogItem & {
  files: SkillFileDescriptor[];
};

export type SkillFileContent = {
  path: string;
  mimeType: string;
  size: number;
  content: string;
  truncated: boolean;
};

export type UpdateSkillInput = {
  name?: string;
  version?: string;
  source?: string;
  category?: string;
  description?: string;
  featured?: boolean;
};

export type SetSkillEnabledResult = {
  id: string;
  enabled: boolean;
  entry: string;
};

export const getSkillCatalog = () =>
  get<{ skills: SkillCatalogItem[]; disabledIds?: string[] }>(`${SKILLS_ROUTE}/catalog`);

export const getSkillDetail = (id: string) =>
  get<SkillDetail>(`${SKILLS_ROUTE}/${encodeURIComponent(id)}`);

export const getSkillFileContent = (id: string, filePath: string) => {
  const encodedPath = filePath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return get<SkillFileContent>(
    `${SKILLS_ROUTE}/${encodeURIComponent(id)}/files/${encodedPath}`,
  );
};

export const importSkillMarkdown = (file: File) => {
  const formData = new FormData();
  formData.append("file", file);
  return post<SkillDetail>(`${SKILLS_ROUTE}/import`, formData);
};

export const updateSkill = (id: string, input: UpdateSkillInput) =>
  put<SkillDetail>(`${SKILLS_ROUTE}/${encodeURIComponent(id)}`, input);

export const setSkillEnabled = (id: string, enabled: boolean) =>
  put<SetSkillEnabledResult>(
    `${SKILLS_ROUTE}/${encodeURIComponent(id)}/enabled`,
    { enabled },
  );

export const deleteSkill = (id: string) =>
  del<{ id: string }>(`${SKILLS_ROUTE}/${encodeURIComponent(id)}`);

export const installSkillRuntime = (id: string) =>
  post<SkillDetail>(`${SKILLS_ROUTE}/${encodeURIComponent(id)}/runtime/install`, {});

export type PackageChoice = {
  file: string;
  id: string;
  installed: boolean;
  disabled: boolean;
  protected: boolean;
};

export function importSkillPackage(files: File[], choice?: PackageChoice) {
  const data = new FormData();
  for (const file of files) {
    data.append(file.webkitRelativePath ? "path:" + encodeURIComponent(file.webkitRelativePath) : "file", file);
  }
  const params = choice ? {file: choice.file, replace: choice.installed ? choice.id : undefined} : {preview: "1"};
  return post<SkillDetail | {choices: PackageChoice[]}>(SKILLS_ROUTE + "/import", data, {params});
}

export async function exportSkillPackage(id: string) {
  const {data} = await client.get<Blob>(SKILLS_ROUTE + "/" + encodeURIComponent(id) + "/export", {responseType: "blob"});
  const link = document.createElement("a");
  link.href = URL.createObjectURL(data);
  link.download = id + ".zip";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
