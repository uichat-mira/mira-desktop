import { useState, type ReactNode } from "react";
import { ChevronUp, History, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";
import AvatarPicker, { type AvatarPickerOption } from "@/shared/ui/AvatarPicker";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import TagInput from "@/shared/ui/TagInput";
import type { RoleField, RoleLlmProfile } from "../types";
import RoleEditorMenu from "./RoleEditorMenu";
import RoleEditorFrame from "./RoleEditorFrame";
import RoleDocument from "./RoleDocument";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

interface RoleEditorProps {
  draftAvatarId: string | null;
  draftName: string;
  draftSummary: string;
  draftTags: string[];
  draftValues: Record<RoleField, string>;
  draftLlmProfile: RoleLlmProfile;
  avatarOptions: AvatarPickerOption[];
  isEdited: boolean;
  hasDraft: boolean;
  busy: boolean;
  versionStatus: ReactNode;
  onHistory: () => void;
  onExport?: () => void;
  toolbar: ReactNode;
  isCoreContentEmpty: boolean;
  formErrors: { name?: string; summary?: string };
  onAvatarChange: (option: AvatarPickerOption) => void;
  onAvatarClear: () => void;
  onNameChange: (value: string) => void;
  onSummaryChange: (value: string) => void;
  onTagsChange: (tags: string[]) => void;
  onFieldChange: (field: RoleField, value: string) => void;
  onOpenFieldDrawer: (field: RoleField) => void;
  onOpenLlmProfileDrawer: () => void;
  onOpenPreferences: () => void;
  onPreviewOpen: () => void;
  onSave: () => void;
  onSaveDraft: () => void;
  onReset: () => void;
  onManage: () => void;
}

export default function RoleEditor(props: RoleEditorProps) {
  const t = useRoleTranslation();
  const { t: globalT } = useTranslation();
  const { busy, isEdited, hasDraft, draftValues } = props;
  const [editingProfile, setEditingProfile] = useState(false);
  const avatar = props.avatarOptions.find(option => option.id === props.draftAvatarId);
  const profileOpen = editingProfile || !!(props.formErrors.name || props.formErrors.summary);
  const toggleLabel = t(profileOpen ? "editorStudio.closeProfile" : "editorStudio.profile");
  return (
    <RoleEditorFrame busy={busy} name={props.draftName || t("form.name")} summary={props.draftSummary}
      avatar={avatar?.src} toolbar={props.toolbar} profileOpen={profileOpen}
      onPreview={props.onPreviewOpen} onOpenPreferences={props.onOpenPreferences}
      status={
        <Button variant="link" size="xs" onClick={props.onHistory}
          aria-label={t("versions.history")} title={t("versions.history")}
          className="max-w-full shrink-0 flex-wrap !justify-start !gap-1.5 !whitespace-normal text-left text-xs [overflow-wrap:anywhere]">
          <History className="size-3.5 shrink-0" />
          {props.versionStatus}
        </Button>
      }
      editProfile={
        <IconButton ariaLabel={toggleLabel} title={toggleLabel} aria-expanded={profileOpen}
          size="xs" className="shrink-0" disabled={!!(props.formErrors.name || props.formErrors.summary)}
          onClick={() => setEditingProfile(!editingProfile)}>
          {profileOpen ? <ChevronUp className="size-4" /> : <Pencil className="size-4" />}
        </IconButton>
      }
      actions={
        <>
          <Button variant="secondary" size="sm" onClick={props.onSaveDraft} disabled={!isEdited}>{t("versions.draft")}</Button>
          <Button variant="primary" size="sm" onClick={props.onSave} disabled={!isEdited && !hasDraft}>{t("versions.publish")}</Button>
          <RoleEditorMenu busy={busy} isEdited={isEdited} onManage={props.onManage}
            onExport={props.onExport} onReset={props.onReset} />
        </>
      }
    >
      {profileOpen && (
        <div className="mb-5 grid min-w-0 gap-3">
          <div className="grid min-w-0 items-start gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            <AvatarPicker
              label={globalT("ui.avatarPicker.title")}
              value={props.draftAvatarId}
              options={props.avatarOptions}
              onChange={props.onAvatarChange}
              onClear={props.onAvatarClear}
              allowClear
            />
            <TextInput label={t("form.name")} value={props.draftName}
              onChange={props.onNameChange} error={props.formErrors.name} />
          </div>
          <TextInput label={t("form.summary")} value={props.draftSummary}
            onChange={props.onSummaryChange} error={props.formErrors.summary} />
          <TagInput label={t("form.tags")} labelHelp={t("form.tagsHelp")} value={props.draftTags}
            onChange={props.onTagsChange} maxTags={3} placeholder={t("form.tagsPlaceholder")} />
        </div>
      )}
      {props.isCoreContentEmpty && (
        <p className="mb-2 text-xs leading-5 text-warning-text">{t("form.coreContentEmpty")}</p>
      )}
      <RoleDocument draftValues={draftValues} draftLlmProfile={props.draftLlmProfile}
        onFieldChange={props.onFieldChange} onOpenFieldDrawer={props.onOpenFieldDrawer}
        onOpenLlmProfileDrawer={props.onOpenLlmProfileDrawer} />
    </RoleEditorFrame>
  );
}
