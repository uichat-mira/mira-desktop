import { useEffect, useState } from "react";
import {
  cloneRole, createRole, getRoleById, getRoleVersions, listRoles, publishRoleDraft, rollbackRole,
  saveRoleDraft, updateRole, type RoleContent, type RoleHistory, type RoleSummary,
} from "@/shared/api/roles";
import { getRoleActivation } from "@/shared/api/roleLifecycle";
import { message } from "@/shared/ui/Message";
import { Modal } from "@/shared/ui/Modal";
import type { RoleField, RoleLlmProfile } from "../types";
import { useBuiltinLibrary } from "./useBuiltinLibrary";
import { useStudioPreview } from "./useStudioPreview";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import { ROLE_NAME_LIMIT, normalizeLlmProfile, patchLlmProfileNumber, validateRoleForm, type RoleFormErrors } from "../utils";

function content({ name, summary, tags, avatarId, prompt }: RoleContent): RoleContent {
  return { name, summary, tags, avatarId, prompt };
}

function profileFields(profile?: RoleLlmProfile) {
  const { maxTokens, ...sampling } = normalizeLlmProfile(profile);
  return { sampling, output: maxTokens?.toString() ?? "" };
}

export function useRoles() {
  const t = useRoleTranslation();
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [selectedRoleId, select] = useState("");
  const [reload, setReload] = useState<{ id?: string }>({});
  const [isLoading, setIsLoading] = useState(true);
  const [failure, setFailure] = useState<"load" | "save">();
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState<{ history: RoleHistory; enabled: boolean }>();
  const [edits, setEdits] = useState<RoleContent>();
  const [formErrors, setFormErrors] = useState<RoleFormErrors>({});
  const [preferencesId, setPreferencesId] = useState<string>();
  const [activeField, setActiveField] = useState<RoleField | null>(null);
  const [fieldEditorValue, setFieldEditorValue] = useState("");
  const [fieldEditorKey, setFieldEditorKey] = useState(0);
  const [profile, setProfile] = useState<ReturnType<typeof profileFields>>();

  const library = useBuiltinLibrary(roles, selectedRoleId, isLoading);
  const localId = library.resolve(library.selectedId);
  const selectedRole = roles.find(role => role.id === localId);
  const history = details?.history.personaId === localId &&
    details.history.generation === selectedRole?.generation ? details.history : undefined;
  const saved = history?.draft ?? (selectedRole && content(selectedRole));
  const draft = edits ?? saved;
  const isEdited = !!edits && JSON.stringify(edits) !== JSON.stringify(saved);
  const enabled = !!history && details?.enabled === true;
  const { revokePreview, ...preview } = useStudioPreview(draft, history, isEdited, enabled);
  const { sampling, output } = profile ?? profileFields(selectedRole?.llmProfile);
  const limit = Number(output);
  const invalidOutput = output !== "" && (!/^\d+$/.test(output) || !Number.isSafeInteger(limit) || limit <= 0);
  const draftLlmProfile = { ...sampling, ...(output && !invalidOutput ? { maxTokens: limit } : {}) };

  function focus(id: string) {
    select(id);
    setDetails(undefined);
    setFailure(undefined);
    setEdits(undefined);
    setFormErrors({});
    setActiveField(null);
    setProfile(undefined);
    setPreferencesId(undefined);
    preview.closePreview();
  }

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    listRoles().then(items => {
      if (!active) return;
      setRoles(items);
      focus(items.find(item => item.id === reload.id)?.id ?? items[0]?.id ?? "");
    }).catch(() => {
      if (active) setFailure("load");
    }).finally(() => {
      if (active) setIsLoading(false);
    });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => {
    if (!selectedRole) return;
    let active = true;
    const { id, generation } = selectedRole;
    Promise.all([getRoleVersions(id), getRoleActivation(id)]).then(([versions, activation]) => {
      if (!active) return;
      if (versions.generation !== generation || activation.generation !== generation) {
        setFailure("load");
        return;
      }
      if (!activation.enabled) revokePreview();
      setDetails({ history: versions, enabled: activation.enabled });
    }).catch(() => { if (active) setFailure("load"); });
    return () => { active = false; };
  }, [selectedRole, selectedRoleId, revokePreview]);

  // First use creates a local target, not a new selection. Keep the current
  // trial pinned to its original prompt and consent until explicitly closed.
  async function attachBuiltin(packageId: string, id: string, revisionId: string) {
    if (selectedRole?.id === id && selectedRole.revisionId === revisionId) return;
    const role = await getRoleById(id);
    if (role.revisionId !== revisionId) throw new Error("Bundled persona changed");
    select(library.selectedId);
    library.link(packageId, role);
    setRoles(current => [...current.filter(item => item.id !== role.id), role]);
  }

  function beforeLeaving(action: () => void) {
    if (busy) return;
    if (!isEdited) return action();
    Modal.confirm({
      title: t("versions.leaveTitle"), description: t("versions.leaveBody"),
      confirmText: t("versions.leave"), onConfirm: action,
    });
  }

  function edit(fields: Partial<RoleContent>) {
    if (!draft || busy) return;
    setEdits({ ...draft, ...fields });
  }

  function replace(savedRole: RoleSummary) {
    setRoles(current => current.map(role => role.id === savedRole.id ? savedRole : role));
  }

  async function mutate(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await work();
    } catch (error) {
      setFailure("save");
      message.error(error instanceof Error ? error.message : t("versions.unknown"));
    } finally {
      setBusy(false);
    }
  }

  function add(make: () => Promise<RoleSummary>) {
    beforeLeaving(() => void mutate(async () => {
      const created = await make();
      setRoles(current => [created, ...current]);
      focus(created.id);
      message.success(t("messages.created"));
    }));
  }

  function save(publish: boolean) {
    if (!selectedRole || !history || !draft || busy) return;
    const errors = validateRoleForm(t, draft);
    setFormErrors(errors);
    if (Object.keys(errors).length) return message.error(t("messages.validationFailed"));

    const run = () => mutate(async () => {
      let target = selectedRole;
      if (isEdited) {
        target = await saveRoleDraft(target.id, target.generation, {
          ...draft, name: draft.name.trim(), summary: draft.summary.trim(),
        });
        // If publishing fails the draft still exists and owns the new generation.
        replace(target);
      }
      if (publish) replace(await publishRoleDraft(target.id, target.generation));
      setEdits(undefined);
      message.success(t(publish ? "versions.published" : "versions.saved"));
    });
    if (publish && !history.currentRevisionId) {
      Modal.confirm({
        title: draft.name, description: t("versions.allow"),
        confirmText: t("versions.enable"), onConfirm: run,
      });
    } else void run();
  }

  function restore(revisionId: string) {
    if (!selectedRole || isEdited) return;
    return mutate(async () => {
      replace(await rollbackRole(selectedRole.id, selectedRole.generation, revisionId));
      message.success(t("versions.rolled"));
    });
  }

  function saveProfile() {
    if (!selectedRole || !profile || invalidOutput) return;
    const clear = !output && selectedRole.llmProfile.maxTokens !== undefined;
    void mutate(async () => {
      replace(await updateRole(selectedRole.id, {
        expectedGeneration: selectedRole.generation,
        llmProfile: clear ? { ...sampling, maxTokens: null } : draftLlmProfile,
      }));
      preview.closePreview();
      setProfile(undefined);
      message.success(t("llmProfile.messages.saved"));
    });
  }

  function resetFieldEditor(field = activeField) {
    if (!field || !draft) return;
    setActiveField(field);
    setFieldEditorValue(draft.prompt[field]);
    setFieldEditorKey(current => current + 1);
  }

  return {
    roles, library, attachBuiltin, isLoading, selectedRole, selectedRoleId, history, busy, failure, draft,
    enabled,
    refresh: (id = selectedRoleId) => {
      preview.closePreview();
      setReload({ id });
    },
    retry: () => beforeLeaving(() => setReload({ id: selectedRoleId })),
    setSelectedRoleId: (id: string) => {
      if (selectedRoleId !== id) beforeLeaving(() => focus(id));
    },
    editingPreferences: !!selectedRole && preferencesId === selectedRole.id,
    openPreferences: () => setPreferencesId(selectedRole?.id),
    closePreferences: () => setPreferencesId(undefined),
    draftName: draft?.name ?? "",
    draftLlmProfile, isEdited, formErrors,
    setDraftField: (field: RoleField, value: string) => {
      if (draft) edit({ prompt: { ...draft.prompt, [field]: value } });
    },
    setDraftName: (name: string) => edit({ name }),
    setDraftSummary: (summary: string) => edit({ summary }),
    setDraftTags: (tags: string[]) => edit({ tags }),
    setDraftAvatarId: (avatarId: string | null) => edit({ avatarId }),
    copyBuiltin: (source: RoleContent) => add(() => {
      const suffix = " · " + t("library.copySuffix");
      const name = source.name.slice(0, ROLE_NAME_LIMIT - suffix.length).trimEnd() + suffix;
      return createRole({ ...source, name, status: "draft" });
    }),
    handleNewRole: () => add(() => createRole({ name: t("defaults.newName"), status: "draft" })),
    handleSave: () => save(true),
    saveDraft: () => save(false),
    clone: (revisionId: string) => selectedRole && add(() => cloneRole(selectedRole.id, revisionId)),
    restore,
    resetDraft: () => {
      setEdits(undefined);
      setFormErrors({});
    },
    ...preview,
    activeField, fieldEditorValue, setFieldEditorValue, fieldEditorKey,
    openFieldDrawer: (field: RoleField) => resetFieldEditor(field),
    closeFieldDrawer: () => setActiveField(null),
    resetFieldEditor: () => resetFieldEditor(),
    handleSaveField: () => {
      if (activeField && draft) edit({ prompt: { ...draft.prompt, [activeField]: fieldEditorValue } });
      setActiveField(null);
    },
    isLlmProfileDrawerOpen: profile !== undefined,
    outputField: { value: output, invalid: invalidOutput },
    openLlmProfileDrawer: () => setProfile(profileFields(selectedRole?.llmProfile)),
    closeLlmProfileDrawer: () => setProfile(undefined),
    patchDraftLlmProfile: (key: keyof RoleLlmProfile, value: string) =>
      setProfile(current => {
        const fields = current ?? profileFields(selectedRole?.llmProfile);
        return key === "maxTokens"
          ? { ...fields, output: value }
          : { ...fields, sampling: patchLlmProfileNumber(fields.sampling, key, value) };
      }),
    resetDraftLlmProfile: () => setProfile(profileFields(selectedRole?.llmProfile)),
    handleSaveLlmProfile: saveProfile,
  };
}
