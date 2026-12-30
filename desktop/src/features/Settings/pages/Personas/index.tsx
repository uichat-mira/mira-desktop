import { useMemo, useState } from "react";
import { useAuth } from "@/app/providers/AuthProvider";
import { History } from "lucide-react";
import { getBuiltinAvatarPack16Options } from "@/shared/avatars";
import type { RoleContent } from "@/shared/api/roles";
import { message } from "@/shared/ui/Message";
import { Button } from "@/shared/ui/Button";
import Badge from "@/shared/ui/Badge";
import { PersonaAvatarScope, usePersonaAvatar } from "@/features/chat/components/PersonaAvatar";
import SettingsPageLayout from "../../components/SettingsPageLayout";
import PersonaBudgetSettings from "./components/PersonaBudgetSettings";
import StudioWorkspace from "./components/StudioWorkspace";
import RoleEditor from "./components/RoleEditor";
import RoleFieldDrawer from "./components/RoleFieldDrawer";
import RoleList from "./components/RoleList";
import RoleLlmProfileDrawer from "./components/RoleLlmProfileDrawer";
import RolePreferencesDrawer from "./components/RolePreferencesDrawer";
import RolePreviewDrawer from "./components/RolePreviewDrawer";
import RoleTransfer from "./components/RoleTransfer";
import RoleVersions from "./components/RoleVersions";
import RolePlacement from "./components/RolePlacement";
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
  const { selectedRole, history, roles, draft, isEdited, isLoading, busy, enabled, failure } = manager;
  const labeled = useMemo(() => localRoleLabels(roles), [roles]);
  const transferTarget = labeled.find(role => role.id === selectedRole?.id);
  const [transfer, openTransfer] = useState<Transfer>();
  const [versions, showVersions] = useState(false);
  const { snapshot, previewChanged } = manager;
  const avatarOptions = useMemo(() => getBuiltinAvatarPack16Options(), []);
  const avatarSrcMap = useMemo(() => new Map(avatarOptions.map(option => [option.id, option.src])), [avatarOptions]);
  const [previewRequest, requestPreview] = useState(0);
  const preview = snapshot ?? draft;
  const image = usePersonaAvatar(draft?.avatarId);
  const previewImage = usePersonaAvatar(preview?.avatarId);
  const previewLabel = snapshot?.version || (snapshot
    ? t("studio.snapshot", { number: snapshot.sequence })
    : t("status.draft"));
  const active = selectedRole && history?.currentRevisionId;
  const modified = !!history?.draft || isEdited;

  function previewDraft(content?: RoleContent, revisionId?: string) {
    // Focusing a collapsed panel must not silently adopt edits.
    if (content && revisionId) manager.startPreview(content, revisionId);
    else if (!snapshot) manager.startPreview();
    showVersions(false);
    requestPreview(n => n + 1);
  }
  function openImport() {
    if (isEdited) return message.info(t("versions.saveBefore"));
    openTransfer("import");
  }

  return (
    <>
      <SettingsPageLayout miniTitle={t("page.miniTitle")} title={t("page.title")}
        slot={<PersonaBudgetSettings />} contentClassName="pt-4" scrollBody={false}>
        <StudioWorkspace selectedId={manager.selectedRoleId} previewOpen={!!snapshot}
          previewRequest={previewRequest}
          library={returnToEditor => (
            <RoleList roles={labeled} isLoading={isLoading} selectedRoleId={manager.selectedRoleId}
              avatarSrcMap={avatarSrcMap} onSelectRoleId={id => {
                if (id === manager.selectedRoleId) returnToEditor();
                else manager.setSelectedRoleId(id);
              }}
              onNewRole={manager.handleNewRole} onImport={openImport} disabled={busy || isLoading} />
          )}
          preview={preview && (snapshot || history) && !isLoading && failure !== "load" && (
            <RolePreviewDrawer key={manager.selectedRoleId + ":" + (snapshot?.sequence ?? 0)}
              history={history} onStart={() => previewDraft()} open={!!snapshot} roleName={preview.name}
              roleAvatarSrc={previewImage} roleId={snapshot?.enabled ? selectedRole?.id : undefined}
              revisionId={snapshot?.revisionId} revisionLabel={previewLabel}
              onSwitch={previewChanged && !busy && draft?.name.trim() ? () => manager.startPreview() : undefined}
              changed={previewChanged} prompt={preview.prompt} onClose={manager.closePreview} />
          )}
        >
          {isLoading || (!history && selectedRole && !failure) ? (
            <p role="status" className="m-auto text-sm text-text-secondary">{t("versions.loading")}</p>
          ) : failure === "load" ? (
            <div role="alert" className="m-auto space-y-3 text-center text-sm text-text-secondary">
              <p>{t("versions.failed")}</p>
              <Button size="sm" onClick={manager.retry}>{t("versions.retry")}</Button>
            </div>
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
              toolbar={
                <>
                  {failure === "save" && (
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs text-danger-text">
                      {t("versions.conflict")}
                      <Button variant="secondary" size="sm" onClick={manager.retry}>{t("versions.retry")}</Button>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1">
                    {active && !enabled && <Badge variant="muted">{t("versions.disabled")}</Badge>}
                    {modified && <Badge variant="muted">{t(isEdited ? "versions.unsaved" : "versions.savedDraft")}</Badge>}
                    <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => showVersions(true)}>
                      <History className="size-4" />{t("versions.history")}
                      {active && <span className="text-text-secondary">{t("versions.live", { version: versionName(history, active) })}</span>}
                    </Button>
                    {active && <Button variant="ghost" size="sm" onClick={() => openTransfer("export")}>{t("versions.export")}</Button>}
                    {active && modified && (
                      <span className="w-full break-words text-xs text-text-secondary [overflow-wrap:anywhere]">
                        {t("versions.target", { name: selectedRole.name, version: versionName(history, active) })}
                        {" · "}{t("versions.publishedOnly")}
                      </span>
                    )}
                    {active && enabled && <RolePlacement role={selectedRole} history={history} />}
                  </div>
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
      </SettingsPageLayout>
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
