import { useMemo, useState } from "react";
import { useAuth } from "@/app/providers/AuthProvider";
import { getBuiltinAvatarPack16Options } from "@/shared/avatars";
import type { PersonaChoice } from "@/shared/api/personaSelection";
import type { RoleContent } from "@/shared/api/roles";
import { message } from "@/shared/ui/Message";
import { Button } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import { PersonaAvatarScope, usePersonaAvatar } from "@/features/chat/components/PersonaAvatar";
import PersonaBudgetSettings from "./components/PersonaBudgetSettings";
import StudioWorkspace from "./components/StudioWorkspace";
import BuiltinPersonaView from "./components/BuiltinPersonaView";
import RoleEditor from "./components/RoleEditor";
import RoleFieldDrawer from "./components/RoleFieldDrawer";
import RoleList from "./components/RoleList";
import RoleLlmProfileDrawer from "./components/RoleLlmProfileDrawer";
import RolePreferencesDrawer from "./components/RolePreferencesDrawer";
import RolePreviewDrawer from "./components/RolePreviewDrawer";
import RoleTransfer from "./components/RoleTransfer";
import RoleVersions from "./components/RoleVersions";
import RolePlacement from "./components/RolePlacement";
import { prepareBuiltin } from "./hooks/useBuiltinLibrary";
import { useRoles } from "./hooks/useRoles";
import { useRoleTranslation } from "./i18n/useRoleTranslation";
import { isCoreContentEmpty, localRoleLabels, versionName } from "./utils";
import "./i18n";

type Transfer = "import" | "export" | "lifecycle";

export default function RoleSettings() {
  const { session } = useAuth();
  if (!session) return null;
  return <PersonaAvatarScope key={session.user.id}><PersonaManager /></PersonaAvatarScope>;
}

function PersonaManager() {
  const t = useRoleTranslation();
  const manager = useRoles();
  const { selectedRole, library, history, draft, isEdited, isLoading, enabled, failure } = manager;
  const [applying, setApplying] = useState(false);
  const busy = manager.busy || applying;
  const personal = localRoleLabels(library.personal);
  const { builtin } = library;
  const official = builtin && {
    name: builtin.name, summary: builtin.identity, prompt: builtin.prompt, avatarId: null, tags: [],
  };
  const transferTarget = official ? selectedRole : personal.find(role => role.id === selectedRole?.id);
  const [transfer, openTransfer] = useState<Transfer>();
  const [versions, showVersions] = useState(false);
  const { snapshot } = manager;
  const previewChanged = !official && manager.previewChanged;
  const installed = official && selectedRole ? {
    roleId: selectedRole.id, revisionId: selectedRole.revisionId, name: official.name, avatarId: official.avatarId,
  } : undefined;
  const avatarOptions = useMemo(() => getBuiltinAvatarPack16Options(), []);
  const avatarSrcMap = useMemo(() => new Map(avatarOptions.map(option => [option.id, option.src])), [avatarOptions]);
  const [previewRequest, requestPreview] = useState(0);
  const preview = snapshot ?? official ?? draft;
  const loading = isLoading || (!failure && (library.pending || (!!selectedRole && !history)));
  const canPreview = snapshot || (!loading && failure !== "load");
  const image = usePersonaAvatar(draft?.avatarId);
  const previewImage = usePersonaAvatar(preview?.avatarId);
  const previewLabel = official ? t("transfer.builtins") : snapshot?.version || (snapshot
    ? t("studio.snapshot", { number: snapshot.sequence })
    : t("status.draft"));
  const active = selectedRole && history?.currentRevisionId;
  const modified = !!history?.draft || isEdited;

  function previewDraft(content?: RoleContent, revisionId?: string) {
    // Focusing a collapsed panel must not silently adopt edits.
    if (content && revisionId) manager.startPreview(content, revisionId);
    else if (!snapshot) manager.startPreview(official, installed?.revisionId);
    showVersions(false);
    requestPreview(n => n + 1);
  }
  async function applyBuiltin(apply: (choice: PersonaChoice) => Promise<void>) {
    if (!builtin || busy) return;
    setApplying(true);
    let id: string | undefined;
    try {
      const choice = await prepareBuiltin(builtin);
      id = choice.roleId;
      await manager.attachBuiltin(builtin.packageId, choice.roleId, choice.revisionId);
      await apply(choice);
    } catch {
      message.error(t(id ? "library.applyFailed" : "transfer.confirmFailed"));
    } finally {
      setApplying(false);
    }
  }

  function openImport() {
    if (isEdited) return message.info(t("versions.saveBefore"));
    openTransfer("import");
  }

  return (
    <>
      <StudioWorkspace actions={iconOnly => <PersonaBudgetSettings iconOnly={iconOnly} />} selectedId={library.selectedId} previewOpen={!!snapshot}
        previewRequest={previewRequest} onPreview={() => previewDraft()}
        library={returnToEditor => (
          <RoleList roles={personal} builtins={library.entries} builtinError={library.failed}
            onRetryBuiltins={library.retry} isLoading={isLoading} selectedRoleId={library.selectedId}
            avatarSrcMap={avatarSrcMap} onSelectRoleId={id => {
              if (id === library.selectedId) returnToEditor();
              else manager.setSelectedRoleId(id);
            }}
            onNewRole={manager.handleNewRole} onImport={openImport} disabled={busy || isLoading} />
        )}
        preview={preview && canPreview && (
          <RolePreviewDrawer key={library.selectedId + ":" + (snapshot?.sequence ?? 0)}
            history={history} inline open={!!snapshot} roleName={preview.name}
            roleAvatarSrc={previewImage} roleId={snapshot?.enabled ? selectedRole?.id : undefined}
            revisionId={snapshot?.revisionId} revisionLabel={previewLabel}
            onSwitch={previewChanged && !busy && draft?.name.trim() ? () => manager.startPreview() : undefined}
            changed={previewChanged} prompt={preview.prompt} onClose={manager.closePreview} />
        )}
      >
        {loading && !official ? (
          <p role="status" className="m-auto text-sm text-text-secondary">{t("versions.loading")}</p>
        ) : failure === "load" ? (
          <div role="alert" className="m-auto space-y-3 text-center text-sm text-text-secondary">
            <p>{t("versions.failed")}</p>
            <Button size="sm" onClick={manager.retry}>{t("versions.retry")}</Button>
          </div>
        ) : official ? (
          <BuiltinPersonaView key={library.selectedId} content={official} busy={busy || loading}
            installed={installed} history={history} disabled={!!history && !enabled}
            onOpenPreferences={installed ? manager.openPreferences : undefined}
            onOpenLlmProfile={installed ? manager.openLlmProfileDrawer : undefined}
            onManage={installed ? () => openTransfer("lifecycle") : undefined}
            onExport={active ? () => openTransfer("export") : undefined}
            onPreview={() => previewDraft()} onCopy={() => manager.copyBuiltin(official)} onUse={applyBuiltin} />
        ) : selectedRole && draft && history ? (
          <RoleEditor key={selectedRole.id} onFieldChange={manager.setDraftField}
            draftAvatarId={draft.avatarId} draftName={draft.name} draftSummary={draft.summary}
            draftTags={draft.tags} draftValues={draft.prompt} draftLlmProfile={manager.draftLlmProfile}
            avatarOptions={draft.avatarId?.startsWith("package:") && image
              ? [{ id: draft.avatarId, src: image, label: draft.name }, ...avatarOptions] : avatarOptions}
            isEdited={isEdited} hasDraft={!!history.draft} busy={busy}
            isCoreContentEmpty={isCoreContentEmpty(draft)} formErrors={manager.formErrors}
            onAvatarChange={option => manager.setDraftAvatarId(option.id)}
            onAvatarClear={() => manager.setDraftAvatarId(null)}
            onNameChange={manager.setDraftName} onSummaryChange={manager.setDraftSummary}
            onTagsChange={manager.setDraftTags} onOpenFieldDrawer={manager.openFieldDrawer}
            onOpenPreferences={manager.openPreferences} onOpenLlmProfileDrawer={manager.openLlmProfileDrawer}
            onPreviewOpen={() => previewDraft()} onSave={manager.handleSave} onSaveDraft={manager.saveDraft}
            onReset={manager.resetDraft} onManage={() => openTransfer("lifecycle")}
            onHistory={() => showVersions(true)} onExport={active ? () => openTransfer("export") : undefined}
            versionStatus={
              <>
                {active && <span>{t("versions.live", { version: versionName(history, active) })}</span>}
                {active && !enabled && <Badge variant="muted">{t("versions.disabled")}</Badge>}
                {modified && <Badge variant="muted">{t(isEdited ? "versions.unsaved" : "versions.savedDraft")}</Badge>}
              </>
            }
            toolbar={
              <>
                {failure === "save" && (
                  <div role="alert" className="flex w-full flex-wrap items-center justify-between gap-2 text-xs text-danger-text">
                    {t("versions.conflict")}
                    <Button variant="secondary" size="sm" onClick={manager.retry}>{t("versions.retry")}</Button>
                  </div>
                )}
                {active && modified && (
                  <p className="mb-2 w-full text-xs text-text-secondary [overflow-wrap:anywhere]">
                    {t("versions.target", { name: selectedRole.name, version: versionName(history, active) })}
                    {" · "}{t("versions.publishedOnly")}
                  </p>
                )}
                {active && enabled && <RolePlacement role={selectedRole} history={history} />}
              </>
            }
          />
        ) : (
          <div className="m-auto space-y-4 px-4 text-center text-sm text-text-secondary">
            <p>{t("versions.empty")}</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => openTransfer("lifecycle")}>{t("versions.manage")}</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={openImport}>{t("actions.import")}</Button>
              <Button size="sm" disabled={busy} onClick={manager.handleNewRole}>{t("actions.new")}</Button>
            </div>
          </div>
        )}
      </StudioWorkspace>
      {transfer && <RoleTransfer mode={transfer} role={transferTarget ?? null} history={history}
        onClose={() => openTransfer(undefined)}
        onChanged={id => { openTransfer(undefined); manager.refresh(id); }} />}
      {versions && history && draft && (
        <RoleVersions history={history} draft={draft} busy={busy} isEdited={isEdited}
          onClose={() => showVersions(false)} onPreview={previewDraft}
          onClone={id => { showVersions(false); manager.clone(id); }}
          onRestore={id => { showVersions(false); void manager.restore(id); }} />
      )}
      {manager.editingPreferences && selectedRole && (
        <RolePreferencesDrawer key={selectedRole.id} role={selectedRole} onClose={manager.closePreferences} />
      )}
      <RoleFieldDrawer activeField={manager.activeField} selectedRoleId={manager.selectedRoleId}
        fieldEditorValue={manager.fieldEditorValue} fieldEditorKey={manager.fieldEditorKey}
        onClose={manager.closeFieldDrawer} onChange={manager.setFieldEditorValue}
        onReset={manager.resetFieldEditor} onSave={manager.handleSaveField} />
      <RoleLlmProfileDrawer open={manager.isLlmProfileDrawerOpen} profile={manager.draftLlmProfile}
        outputField={manager.outputField}
        saving={busy} onClose={manager.closeLlmProfileDrawer} onChange={manager.patchDraftLlmProfile}
        onReset={manager.resetDraftLlmProfile} onSave={manager.handleSaveLlmProfile} />
    </>
  );
}
