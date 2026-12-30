import { useState, type ReactNode } from "react";
import { Bot, ChevronUp, Download, History, MessagesSquare, Pencil, Settings2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import AvatarPicker, { type AvatarPickerOption } from "@/shared/ui/AvatarPicker";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import TagInput from "@/shared/ui/TagInput";
import type { RoleField, RoleLlmProfile } from "../types";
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
      avatar={avatar?.src}
      editProfile={
        <IconButton ariaLabel={toggleLabel} title={toggleLabel} aria-expanded={profileOpen}
          size="sm" disabled={!!(props.formErrors.name || props.formErrors.summary)}
          onClick={() => setEditingProfile(!editingProfile)}>
          {profileOpen ? <ChevronUp className="size-4" /> : <Pencil className="size-4" />}
        </IconButton>
      }
      actions={
        <>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" onClick={props.onOpenPreferences}>
              <MessagesSquare className="size-4" />{t("preferences.title")}
            </Button>
            <Button variant="ghost" size="sm" onClick={props.onPreviewOpen}>
              <Bot className="size-4" />{t("actions.preview")}
            </Button>
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 [@container(max-width:310px)]:[&>button]:px-2">
            <Button variant="ghost" size="sm" onClick={props.onReset}
              disabled={!isEdited}>{globalT("common.actions.reset")}</Button>
            <Button variant="secondary" size="sm" onClick={props.onSaveDraft} disabled={!isEdited}>{t("versions.draft")}</Button>
            <Button variant="primary" size="sm" onClick={props.onSave} disabled={!isEdited && !hasDraft}>{t("versions.publish")}</Button>
          </div>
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
      <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-secondary [overflow-wrap:anywhere]">
          {props.versionStatus}
        </div>
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 [&>button]:gap-1.5 [&>button]:px-2 [@container(max-width:310px)]:[&_svg]:hidden">
          <Button variant="ghost" size="sm" onClick={props.onHistory}>
            <History className="size-4" />{t("versions.history")}
          </Button>
          {props.onExport && (
            <Button variant="ghost" size="sm" onClick={props.onExport}>
              <Download className="size-4" />{t("versions.export")}
            </Button>
          )}
          <Button variant="ghost" size="sm" disabled={isEdited}
            title={isEdited ? t("versions.saveBefore") : undefined} onClick={props.onManage}>
            <Settings2 className="size-4" />{t("versions.manage")}
          </Button>
        </div>
      </div>
      {props.toolbar}
      {props.isCoreContentEmpty && (
        <p className="mb-2 text-xs leading-5 text-warning-text">{t("form.coreContentEmpty")}</p>
      )}
      <RoleDocument draftValues={draftValues} draftLlmProfile={props.draftLlmProfile}
        onFieldChange={props.onFieldChange} onOpenFieldDrawer={props.onOpenFieldDrawer}
        onOpenLlmProfileDrawer={props.onOpenLlmProfileDrawer} />
    </RoleEditorFrame>
  );
}
