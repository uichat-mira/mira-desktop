import { useMemo, useState } from "react";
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
import RoleVersions, { versionName } from "./components/RoleVersions";
import RolePlacement from "./components/RolePlacement";
import { useRoles } from "./hooks/useRoles";
import { useRoleTranslation } from "./i18n/useRoleTranslation";
import { isCoreContentEmpty, localRoleLabels } from "./utils";
import "./i18n";

type Transfer = "import" | "export" | "lifecycle";

export default function RoleSettings() {
  return <PersonaAvatarScope><PersonaManager /></PersonaAvatarScope>;
}

function PersonaManager() {
  const t = useRoleTranslation();
  const manager = useRoles();
  const { selectedRole, history, roles, draft, isEdited, isLoading, busy, enabled, failure } = manager;
  const labeled = useMemo(() => localRoleLabels(roles), [roles]);
  const transferTarget = labeled.find(role => role.id === selectedRole?.id);
  const [transfer, openTransfer] = useState<Transfer>();
  const [versions, showVersions] = useState(false);
  const [sample, setSample] = useState<{ content: RoleContent; revisionId: string }>();
  const avatarOptions = useMemo(() => getBuiltinAvatarPack16Options(), []);
  const avatarSrcMap = useMemo(() => new Map(avatarOptions.map(option => [option.id, option.src])), [avatarOptions]);
  const image = usePersonaAvatar(draft?.avatarId);
  const [previewRequest, requestPreview] = useState(0);
  const currentSample = manager.previewOpen ? sample : undefined;
  const preview = currentSample?.content ?? draft;
  const previewRevision = currentSample?.revisionId ?? (isEdited || history?.draft ? undefined : history?.currentRevisionId ?? undefined);
  const previewImage = usePersonaAvatar(currentSample?.content.avatarId);
  const active = selectedRole && history?.currentRevisionId;
  const modified = !!history?.draft || isEdited;

  function previewDraft(content?: RoleContent, revisionId?: string) {
    setSample(content && revisionId ? { content, revisionId } : undefined);
    showVersions(false);
    requestPreview(n => n + 1);
    manager.setPreviewOpen(true);
  }
  function openImport() {
    if (isEdited) return message.info(t("versions.saveBefore"));
    openTransfer("import");
  }

  return (
    <>
      <SettingsPageLayout miniTitle={t("page.miniTitle")} title={t("page.title")}
        slot={<PersonaBudgetSettings />} contentClassName="pt-4" scrollBody={false}>
        <StudioWorkspace selectedId={manager.selectedRoleId} previewOpen={manager.previewOpen}
          previewRequest={previewRequest}
          library={returnToEditor => (
            <RoleList roles={labeled} isLoading={isLoading} selectedRoleId={manager.selectedRoleId}
              avatarSrcMap={avatarSrcMap} onSelectRoleId={id => {
                if (id === manager.selectedRoleId) returnToEditor();
                else manager.setSelectedRoleId(id);
              }}
              onNewRole={manager.handleNewRole} onImport={openImport} disabled={busy || isLoading} />
          )}
          preview={preview && history && !isLoading && failure !== "load" && (
            <RolePreviewDrawer key={manager.selectedRoleId} onStart={() => previewDraft()}
              open={manager.previewOpen} roleName={preview.name}
              roleAvatarSrc={currentSample ? previewImage : image} roleId={enabled ? selectedRole?.id : undefined}
              revisionId={previewRevision}
              revisionLabel={previewRevision ? versionName(history, previewRevision) : t("status.draft")}
              prompt={preview.prompt} onClose={() => manager.setPreviewOpen(false)} />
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
                    {modified && <Badge variant="muted">{t(isEdited ? "versions.unsaved" : "status.draft")}</Badge>}
                    <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => showVersions(true)}>
                      <History className="size-4" />{t("versions.history")}
                      {active && <span className="text-text-secondary">{versionName(history, active)}</span>}
                    </Button>
                    {active && <Button variant="ghost" size="sm" onClick={() => openTransfer("export")}>{t("versions.export")}</Button>}
                    {active && enabled && <RolePlacement role={selectedRole} />}
                    {active && modified && <span className="w-full text-xs text-text-secondary">{t("versions.publishedOnly")}</span>}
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
