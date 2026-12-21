import { createHash } from "node:crypto";
import path from "node:path";
import { readWorkspaceFileView } from "@/services/workspace-files.service.js";
import { getSkillCatalogDetail } from "@/skills/catalog.js";
import { getDefaultSkillRegistry, resolveUserSkillsRoot } from "@/skills/context/scanner.js";
import { isUnavailableSkillId } from "@/skills/availability.js";
import { PackageInput, readPackageFiles } from "@/skills/skill-package.js";
import { isStandardManifest, parseFrontmatter, skillInvocation, validateSkillSummary } from "@/skills/standard-manifest.js";
import { createMutationDiff } from "@/tools/file-mutation/diff.js";
import { processPackage, withPackageLock } from "./packages.js";

const paths = ["SKILL.md", "references/checklist.md", "examples/cases.md"];
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-|ghp_|github_pat_)[\w-]{16,}|(?:api[_-]?key|password|secret|token|密码|密钥)\s*[:=：]\s*["']?[^\s<{$*]{6,}|Bearer\s+[\w.-]{12,}/i;

export async function reviewDraft(input: Parameters<typeof readWorkspaceFileView>[0], confirm?: string) {
  const id = /^skill-drafts\/([a-z0-9-]+)\/SKILL\.md$/.exec(input.relativePath ?? "")?.[1];
  if (!input.scopeKey || !id || isUnavailableSkillId(id)) throw Error("请从工作区打开技能草稿");
  const draft = new Map<string,string>();
  for (const file of paths) {
    const relativePath = "skill-drafts/" + id + "/" + file;
    const {preview} = await readWorkspaceFileView({...input, relativePath}, "preview");
    if (preview?.kind !== "text" || !preview.text.trim()) throw Error("草稿缺少有效正文 " + file);
    if (credential.test(preview.text)) throw Error("请先移除疑似凭据 " + file);
    draft.set(file, preview.text);
  }
  const {frontmatter,body} = parseFrontmatter(draft.get("SKILL.md")!);
  if (!isStandardManifest(frontmatter) ||
      skillInvocation(frontmatter, id, true, validateSkillSummary(frontmatter, id)) !== "automatic" ||
      !body.includes("references/checklist.md")) throw Error("请检查技能名称、自动调用设置和验收清单引用");

  return withPackageLock(async () => {
    const registry = getDefaultSkillRegistry();
    const disabled = new Set<string>();
    await registry.refresh(disabled);
    const existing = registry.get(id);
    if (disabled.has(id)) throw Error("请先启用同名技能");
    if (existing && (await getSkillCatalogDetail(id))?.origin !== "user") throw Error("不能覆盖内置技能");
    const previous = existing ? await readPackageFiles(resolveUserSkillsRoot(), path.dirname(existing.entry)) : new Map<string,Buffer>();
    const merged = new PackageInput();
    const hash = createHash("sha256").update(JSON.stringify([input.scopeKey,id,Boolean(existing)]));
    // Revision bytes must have the same order regardless of the host locale.
    const files = [...previous.keys()].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
    for (const file of files) {
      const bytes = previous.get(file)!;
      hash.update(JSON.stringify([file,bytes.length])).update(bytes);
      if (!draft.has(file)) merged.add(file,bytes);
    }
    const changes = [];
    for (const [file,text] of draft) {
      const bytes = Buffer.from(text);
      merged.add(file,bytes);
      hash.update(JSON.stringify([file,text]));
      const old = previous.get(file);
      if (old?.equals(bytes)) continue;
      const before = old ? new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(old) : "";
      const patch = old && await createMutationDiff({oldPath:file,newPath:file,beforeText:before,afterText:text});
      changes.push({file,text,...(patch && patch.diff && !patch.diffTruncated ? {diff:patch.diff} : old ? {before} : {})});
    }
    const revision = hash.digest("hex");
    if (confirm === undefined) return {id,revision,updating:Boolean(existing),changes};
    if (confirm !== revision || !changes.length) throw Error("草稿或已安装版本发生变化，请重新预览");
    await processPackage({files:merged.files},{file:"SKILL.md",replace:existing ? id : undefined});
    return {id,saved:true};
  });
}
