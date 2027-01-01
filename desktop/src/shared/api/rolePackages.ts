import type { RoleContent } from "./roles";
import { get, post } from "../lib/request";

export interface BuiltinPersona {
  packageId: string;
  name: string;
  identity: string;
  prompt: RoleContent["prompt"];
  installed?: { personaId: string; revisionId: string };
  archiveBase64: string;
}

export function listBuiltinPersonas() {
  return get<BuiltinPersona[]>("/roles/packages/builtins");
}

export type PackageTarget =
  | { kind: "install" }
  | { kind: "update"; personaId: string; expectedGeneration: number };

export interface PersonaPackage {
  manifest: {
    name: string;
    packageId: string;
    version: string;
    author?: string;
    files: { avatar?: string };
  };
  sha256: string;
  entries: { path: string; bytes: number; sha256: string }[];
  soul: string;
  identity?: string;
  style?: string;
  examples?: { path: string; text: string }[];
  avatarBase64?: string;
}

export interface PackagePreview {
  package: PersonaPackage;
  previous?: PersonaPackage;
  changes: { path: string; change: "added" | "changed" | "removed" | "unchanged" }[];
  target: PackageTarget;
  previewId: string;
  expiresAt: number;
}

export interface SoulDraft {
  soul: string;
  sha256: string;
}

export interface PersonaArchive {
  archiveBase64: string;
  package: PersonaPackage;
}

// The selected File stays in the renderer. Reread its bytes for confirmation
// so an expired or replaced file cannot reuse a previously issued consent.
function encodeFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(file);
  });
}

export async function previewPackage(file: File, target: PackageTarget) {
  return post<PackagePreview>("/roles/packages/preview", { archiveBase64: await encodeFile(file), target });
}

export async function confirmPackage(file: File, preview: PackagePreview) {
  const { target, previewId } = preview;
  return post<{ personaId: string; revisionId: string }>("/roles/packages/confirm", {
    archiveBase64: await encodeFile(file), target, previewId, sha256: preview.package.sha256, confirmed: true,
  });
}

export async function previewSoul(file: File) {
  return post<SoulDraft>("/roles/packages/soul", { soulBase64: await encodeFile(file) });
}

export function exportRolePackage(id: string, revisionId: string, metadata: {
  packageId?: string; version?: string; author?: string;
}) {
  return post<PersonaArchive>(
    `/roles/${encodeURIComponent(id)}/versions/${encodeURIComponent(revisionId)}/export`, metadata,
  );
}

function decodeArchive(archiveBase64: string) {
  return Uint8Array.from(atob(archiveBase64), char => char.charCodeAt(0));
}

export function builtinPersonaFile(item: BuiltinPersona) {
  return new File([decodeArchive(item.archiveBase64)], item.packageId + ".mira-persona", { type: "application/zip" });
}

export function saveRolePackage({ archiveBase64, package: { manifest } }: PersonaArchive) {
  const bytes = decodeArchive(archiveBase64);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  link.download = `${manifest.packageId}-${manifest.version}.mira-persona`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
