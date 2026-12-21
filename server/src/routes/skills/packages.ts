import type { FastifyRequest } from "fastify";
import { MAX_BYTES, MAX_FILES, PackageInput, decodeMarkdown, packageChoices, selectFiles } from "@/skills/skill-package.js";
import { getDefaultSkillRegistry } from "@/skills/context/scanner.js";
import { importMarkdownSkill } from "@/skills/user-skills.js";
import { getSkillCatalogDetail, listSkillCatalogSummaries } from "@/skills/catalog.js";
import { isStandardManifest, parseFrontmatter } from "@/skills/standard-manifest.js";

export async function readUpload(request: FastifyRequest, preview: boolean) {
  const input = new PackageInput();
  let single: string | undefined;
  const limits = {files: MAX_FILES, parts: MAX_FILES + 1, fileSize: MAX_BYTES, fields: 0};
  for await (const part of request.parts({limits})) {
    if (part.type !== "file" || single) throw new Error("请选择一个技能包");
    const bytes = await part.toBuffer();
    if (part.file.truncated) throw new Error("文件过大");
    if (part.fieldname.startsWith("path:")) {
      input.add(decodeURIComponent(part.fieldname.slice(5)), bytes);
    } else if (input.files.size === 0 && part.fieldname === "file") {
      single = part.filename;
      if (/\.zip$/i.test(single)) input.unzip(bytes);
      else if (/\.md$/i.test(single)) input.add("SKILL.md", bytes);
      else throw new Error("请选择 ZIP 或 Markdown 文件");
    } else throw new Error("无效的技能包");
  }
  if (single && /\.md$/i.test(single)) {
    const content = decodeMarkdown(input.files.get("SKILL.md")!);
    if (!preview || !isStandardManifest(parseFrontmatter(content).frontmatter)) {
      return {markdown: {fileName: single, content}, files: input.files};
    }
  }
  return {files: input.files};
}

type Selection = {file?: string; replace?: string};

// Only the short publish/rediscover cycle needs serialization, never the upload.
let pending = Promise.resolve();
export function withPackageLock<T>(operation: () => Promise<T>) {
  const result = pending.then(operation);
  pending = result.then(() => {}, () => {});
  return result;
}

export function publish(upload: Awaited<ReturnType<typeof readUpload>>, selection: Selection) {
  return withPackageLock(() => processPackage(upload, selection));
}

export async function processPackage({markdown, files}: Awaited<ReturnType<typeof readUpload>>, selection: Selection) {
  const disabled = new Set<string>();
  const catalog = await listSkillCatalogSummaries(disabled);
  const protectedIds = new Set(catalog.filter(s => s.origin !== "user").map(s => s.id));
  let input;
  if (markdown) {
    input = markdown;
  } else {
    const choices = packageChoices(files);
    if (!selection.file) {
      return {choices: choices.map(({file, id}) => ({
        file, id, disabled: disabled.has(id), protected: protectedIds.has(id),
        installed: catalog.some(s => s.id === id),
      }))};
    }
    const chosen = choices.find(c => c.file === selection.file);
    if (!chosen || disabled.has(chosen.id)) throw new Error("请选择可安装的技能");
    if (selection.replace && (selection.replace !== chosen.id || !catalog.some(s => s.id === chosen.id && s.origin === "user"))) {
      throw new Error("更新目标已变更");
    }
    input = {fileName: "SKILL.md", content: chosen.content, files: selectFiles(files, chosen.prefix), replace: selection.replace};
  }
  const registry = getDefaultSkillRegistry();
  const result: {detail: Awaited<ReturnType<typeof getSkillCatalogDetail>>} = {detail: null};
  try {
    await importMarkdownSkill({...input, protectedIds, verify: async (id, entry) => {
      registry.invalidate();
      result.detail = await getSkillCatalogDetail(id);
      if (result.detail?.origin !== "user" || registry.get(id)?.entry !== entry) throw new Error("导入的技能无法加载");
    }});
    return result;
  } catch (error) {
    registry.invalidate();
    throw error;
  }
}
