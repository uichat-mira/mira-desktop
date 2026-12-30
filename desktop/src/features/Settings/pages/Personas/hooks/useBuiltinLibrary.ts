import { useEffect, useMemo, useState } from "react";
import { builtinPersonaFile, confirmPackage, listBuiltinPersonas, previewPackage, type BuiltinPersona } from "@/shared/api/rolePackages";
import { getRoleVersions, type RoleSummary } from "@/shared/api/roles";

// Only an explicit placement action may materialize a bundled persona.
// Preview and confirm the same local archive, never an imported file or a label.
export async function prepareBuiltin(item: BuiltinPersona) {
  // A second window may already have used this edition since the library opened.
  const current = (await listBuiltinPersonas()).find(entry => entry.packageId === item.packageId);
  if (!current || JSON.stringify(current.prompt) !== JSON.stringify(item.prompt) || current.name !== item.name) {
    throw new Error("Bundled persona changed");
  }
  if (current.installed) {
    const { personaId, revisionId } = current.installed;
    return { roleId: personaId, revisionId, name: item.name, avatarId: null };
  }
  const file = builtinPersonaFile(item);
  const preview = await previewPackage(file, { kind: "install" });
  const { personaId, revisionId } = await confirmPackage(file, preview);
  return { roleId: personaId, revisionId, name: item.name, avatarId: null };
}

type Entry = BuiltinPersona & { personal?: boolean };

// Older versions allowed editing the installed instance. A saved draft or
// a rollback must stay reachable independently from the read-only original.
async function classify(item: BuiltinPersona, generations: Map<string, number>): Promise<Entry> {
  const link = item.installed;
  if (!link || (generations.get(link.personaId) ?? 0) <= 1) return item;
  const history = await getRoleVersions(link.personaId);
  return { ...item, personal: !!history.draft || history.versions.length > 1 };
}

export function useBuiltinLibrary(roles: RoleSummary[], selectedId: string, loading: boolean) {
  const [catalog, setCatalog] = useState<Entry[]>();
  const [failed, setFailed] = useState(false);
  const [retry, refresh] = useState(0);

  // Draft saves and sampling edits do not change the published catalog.
  const revisions = useMemo(() => JSON.stringify(roles.map(role => [role.id, role.revisionId])), [roles]);
  useEffect(() => {
    if (loading) return;
    let live = true;
    const generations = new Map(roles.map(role => [role.id, role.generation]));
    listBuiltinPersonas().then(items => Promise.all(items.map(item => classify(item, generations)))).then(items => {
      if (!live) return;
      setCatalog(items);
      setFailed(false);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [loading, revisions, retry]);

  const local = new Map(roles.map(role => [role.id, role]));
  const entries = (catalog ?? []).map(item => {
    const link = item.installed;
    const role = link && local.get(link.personaId);
    const linked = role && role.revisionId === link.revisionId ? role.id : undefined;
    if (linked && !item.personal) local.delete(linked);
    return {
      id: "builtin:" + item.packageId, name: item.name, summary: item.identity,
      avatarId: null, tags: [], status: "active" as const, linked, item,
    };
  });
  const selected = !selectedId ? entries[0] : entries.find(entry => entry.id === selectedId ||
    (entry.linked === selectedId && !local.has(selectedId)));
  return {
    entries, personal: [...local.values()], failed, pending: !catalog && !failed,
    retry: () => refresh(value => value + 1),
    selectedId: selected?.id ?? selectedId,
    builtin: selected?.item,
    resolve: (id: string) => entries.find(entry => entry.id === id)?.linked ?? id,
    link: (packageId: string, role: RoleSummary) => {
      const installed = { personaId: role.id, revisionId: role.revisionId };
      setCatalog(items => items?.map(item => item.packageId === packageId ? { ...item, installed } : item));
    },
  };
}
