import { roleRepository } from "@/db/repositories/role.repository";
import { readRoleAvatar } from "@/db/repositories/role-installations";
import { readRoleRevision } from "@/db/repositories/role-versions";
import { exportPersonaPackage, inspectPersonaPackage, type PersonaPackage } from "@/persona-package";
import { badRequest, notFound } from "@/utils/route-errors";
import { readInstalledPackage } from "./role-installation";
import type { RolePromptResponse } from "./role.service";

type Label = Pick<PersonaPackage["manifest"], "packageId" | "version" | "author">;

// The v1 format has no separate world, scene or constraint files. Preserve
// these sections in the visible SOUL.md and let the user review the result.
function localContent(name: string, prompt: RolePromptResponse, label: Label, avatar?: Buffer): PersonaPackage {
  const soul = [
    prompt.persona,
    prompt.worldview && "## 世界观\n\n" + prompt.worldview,
    prompt.scenario && "## 场景\n\n" + prompt.scenario,
    prompt.constraints && "## 约束\n\n" + prompt.constraints,
  ].filter(Boolean).join("\n\n");
  const examples = prompt.exampleDialogues
    ? [{ path: "examples/dialogue.md", text: prompt.exampleDialogues }] : undefined;
  return {
    manifest: {
      ...label, name, schemaVersion: 1,
      files: {
        soul: "SOUL.md",
        identity: prompt.description ? "IDENTITY.md" : undefined,
        style: prompt.style ? "STYLE.md" : undefined,
        examples: examples?.map(e => e.path),
        avatar: avatar && (avatar[0] === 0x89 ? "avatar.png" : "avatar.webp"),
      },
    },
    soul, identity: prompt.description, style: prompt.style, examples, avatar,
  };
}

function selectedContent(userId: number, id: string, revisionId: string, label?: Label): PersonaPackage {
  const role = roleRepository.findById(id, userId);
  const revision = role && readRoleRevision(role, revisionId);
  if (!revision) throw notFound("Persona version not found");
  if (revision.source) {
    if (label) throw badRequest("Clone before relabeling a third-party persona");
    const { manifest, soul, identity, style, examples, avatarBase64 } = readInstalledPackage(userId, id, revisionId);
    return { manifest, soul, identity, style, examples, avatar: avatarBase64 ? Buffer.from(avatarBase64, "base64") : undefined };
  }
  if (!label) throw badRequest("A local persona requires a package ID and version");
  const { name, promptJson, avatarId } = revision.content;
  const avatar = avatarId?.startsWith("package:") ? readRoleAvatar(userId, id, revisionId) : undefined;
  if (avatarId?.startsWith("package:") && !avatar) throw notFound("Persona avatar not found");
  return localContent(name, JSON.parse(promptJson), label, avatar ?? undefined);
}

export async function previewRoleExport(userId: number, id: string, revisionId: string, label?: Label) {
  const input = selectedContent(userId, id, revisionId, label);
  if (!input.soul.trim()) throw badRequest("SOUL.md requires persona content");
  try {
    const bytes = await exportPersonaPackage(input);
    const { avatar, ...pkg } = await inspectPersonaPackage(bytes);
    return {
      archiveBase64: bytes.toString("base64"),
      package: { ...pkg, avatarBase64: avatar?.toString("base64") },
    };
  } catch {
    throw badRequest("Invalid persona content or package limits exceeded");
  }
}
