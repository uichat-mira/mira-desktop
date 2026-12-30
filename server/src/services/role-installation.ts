import { randomUUID } from "node:crypto";
import { getSqlite } from "@/db";
import { roleConflict, roleRepository } from "@/db/repositories/role.repository";
import { readRoleDraft, readRoleRevision } from "@/db/repositories/role-versions";
import {
  consumeRolePreview, currentRolePackages, issueRolePreview, readRoleAssets, recordRoleAssets,
} from "@/db/repositories/role-installations";
import { readRoleGrant } from "@/db/role-lifecycle";
import { builtinPersonas } from "@/persona-package/builtins";
import { inspectPersonaPackage } from "@/persona-package";
import { createAppError } from "@/utils/errors";
import type { RolePromptResponse } from "./role.service";

type Package = Awaited<ReturnType<typeof inspectPersonaPackage>>;
type Actor = { userId: number; session: string };
type Target = { kind: "install" } | { kind: "update"; personaId: string; expectedGeneration: number };
type Consent = { previewId: string; sha256: string; confirmed: true };
const lifetime = 10 * 60_000;

function missing() {
  return createAppError({ statusCode: 404, code: "NOT_FOUND", message: "Role package not found" });
}

async function inspect(bytes: Buffer) {
  try {
    return await inspectPersonaPackage(bytes);
  } catch {
    throw createAppError({ statusCode: 400, code: "INVALID_PERSONA_PACKAGE", message: "Invalid persona package" });
  }
}

function details(pkg: Package) {
  const { manifest, entries, bytes, examples } = pkg;
  return { manifest, entries, bytes, examples };
}

function view(pkg: Package) {
  const { avatar, ...content } = pkg;
  return { ...content, avatarBase64: avatar?.toString("base64") };
}

function packagePrompt(pkg: Package): RolePromptResponse {
  return {
    persona: pkg.soul, description: pkg.identity ?? "", style: pkg.style ?? "",
    exampleDialogues: pkg.examples?.map(item => item.text).join("\n\n") ?? "",
    worldview: "", scenario: "", constraints: "",
  };
}

export async function builtinLibrary(userId: number) {
  const catalog = await builtinPersonas();
  const current = currentRolePackages(userId);
  return Promise.all(catalog.map(async item => {
    const pkg = await inspectPersonaPackage(Buffer.from(item.archiveBase64, "base64"));
    // ZIP timestamps vary. Compare all entries, including the manifest, never just a name or package ID.
    const entries = JSON.stringify(pkg.entries);
    const match = current.find(row => row.entries === entries);
    return {
      ...item, prompt: packagePrompt(pkg),
      installed: match && { personaId: match.personaId, revisionId: match.revisionId },
    };
  }));
}

function fields(pkg: Package) {
  return {
    name: pkg.manifest.name,
    avatarId: pkg.avatar ? "package:" + pkg.sha256 : null,
    promptJson: JSON.stringify(packagePrompt(pkg)),
    status: "active" as const,
  };
}

export function readInstalledPackage(userId: number, personaId: string, revisionId: string) {
  const role = roleRepository.findById(personaId, userId);
  if (!role) throw missing();
  const revision = readRoleRevision(role, revisionId);
  if (!revision?.source) throw missing();
  const row = readRoleAssets(userId, personaId, revisionId);
  if (!row) throw missing();
  const data: ReturnType<typeof details> = JSON.parse(row.details);
  const prompt: RolePromptResponse = JSON.parse(revision.content.promptJson);
  return {
    ...data, kind: "package" as const, sha256: revision.source.sha256,
    soul: prompt.persona,
    identity: data.manifest.files.identity ? prompt.description : undefined,
    style: data.manifest.files.style ? prompt.style : undefined,
    avatarBase64: row.avatar?.toString("base64"),
  };
}

function resolveTarget(userId: number, target: Target, pkg: Package) {
  if (target.kind === "install") return { binding: JSON.stringify(["install", pkg.sha256]) };
  const { personaId, expectedGeneration } = target;
  const role = roleRepository.findById(personaId, userId);
  if (!role) throw missing();
  const grant = readRoleGrant(userId, personaId);
  if (!grant || role.status !== "active" || role.generation !== expectedGeneration || readRoleDraft(role)) {
    throw roleConflict("Role changed, disabled or has a draft. Resolve before updating.");
  }
  const previous = readInstalledPackage(userId, personaId, role.revisionId);
  // Matching public labels never selects or authorizes a local target.
  if (previous.manifest.packageId !== pkg.manifest.packageId || previous.manifest.author !== pkg.manifest.author) {
    throw roleConflict("Package or author changed. Install as a new persona.");
  }
  return {
    previous,
    binding: JSON.stringify(["update", personaId, expectedGeneration, role.revisionId, grant, pkg.sha256]),
  };
}

function changes(before: Package["entries"], after: Package["entries"]) {
  const old = new Map(before.map(e => [e.path, e.sha256]));
  const next = new Map(after.map(e => [e.path, e.sha256]));
  return [...new Set([...old.keys(), ...next.keys()])].map(path => ({
    path, before: old.get(path), after: next.get(path),
    change: !old.has(path) ? "added" : !next.has(path) ? "removed"
      : old.get(path) !== next.get(path) ? "changed" : "unchanged",
  }));
}

export async function previewRoleInstallation(actor: Actor, target: Target, bytes: Buffer) {
  const db = getSqlite();
  const pkg = await inspect(bytes);
  return db.transaction(() => {
    const { previous, binding } = resolveTarget(actor.userId, target, pkg);
    const previewId = randomUUID();
    const expiresAt = Date.now() + lifetime;
    issueRolePreview(actor, previewId, binding, expiresAt);
    return {
      previewId, expiresAt, target, package: view(pkg), previous,
      changes: changes(previous?.entries ?? [], pkg.entries),
      requiresConfirmation: true, authorVerified: false,
    };
  })();
}

export async function confirmRoleInstallation(actor: Actor, target: Target, bytes: Buffer, consent: Consent) {
  const db = getSqlite();
  const pkg = await inspect(bytes);
  return db.transaction(() => {
    const { binding } = resolveTarget(actor.userId, target, pkg);
    const { userId } = actor;
    if (consent.confirmed !== true || pkg.sha256 !== consent.sha256 ||
        !consumeRolePreview(actor, consent.previewId, binding)) {
      throw roleConflict("Preview changed, expired or already confirmed. Preview again.");
    }
    const { packageId, version } = pkg.manifest;
    const source = { packageId, version, sha256: pkg.sha256 };
    const content = fields(pkg);
    const role = target.kind === "install"
      ? roleRepository.create({ userId, ...content }, source)
      : roleRepository.edit(target.personaId, userId, target.expectedGeneration, () => ({
          fields: content, publish: true, source,
        }));
    if (!role) throw missing();
    recordRoleAssets(role.revisionId, JSON.stringify(details(pkg)), pkg.avatar);
    return {
      personaId: role.id, revisionId: role.revisionId, generation: role.generation,
      status: role.status, source,
    };
  }).immediate();
}
