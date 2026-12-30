import { useState, type ReactNode } from "react";
import { Bot, MessagesSquare, Pencil, ChevronUp } from "lucide-react";
import { useTranslation } from "react-i18next";
import AvatarPicker, { type AvatarPickerOption } from "@/shared/ui/AvatarPicker";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import TagInput from "@/shared/ui/TagInput";
import type { RoleField, RoleLlmProfile } from "../types";
import RoleAvatar from "./RoleAvatar";
import RoleDocument from "./RoleDocument";
import StudioLandscape from "./StudioLandscape";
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
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="stable-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[820px] px-[clamp(1rem,4%,2rem)] pb-5 pt-3">
          {props.toolbar}
          <div className="relative isolate flex min-w-0 items-center gap-4 py-5">
            <StudioLandscape />
            <RoleAvatar name={props.draftName} src={avatar?.src}
              sizeClassName="size-16 shrink-0 ring-2 ring-surface-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="min-w-0 break-words font-serif text-2xl font-semibold text-text-primary">
                  {props.draftName || t("form.name")}
                </h2>
                <IconButton ariaLabel={toggleLabel} title={toggleLabel} aria-expanded={profileOpen}
                  size="sm" disabled={!!(props.formErrors.name || props.formErrors.summary)}
                  onClick={() => setEditingProfile(!editingProfile)}>
                  {profileOpen ? <ChevronUp className="size-4" /> : <Pencil className="size-4" />}
                </IconButton>
              </div>
              <p className="mt-1 line-clamp-2 break-words text-sm text-text-secondary" title={props.draftSummary}>
                {props.draftSummary}
              </p>
            </div>
          </div>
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
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 border-t border-border px-3 py-2">
        <IconButton size="sm" ariaLabel={t("preferences.title")} title={t("preferences.title")}
          onClick={props.onOpenPreferences}>
          <MessagesSquare className="size-4" />
        </IconButton>
        <Button variant="ghost" size="sm" className="gap-1.5" onClick={props.onPreviewOpen}>
          <Bot className="size-4" />{t("actions.preview")}
        </Button>
        <Button variant="ghost" size="sm" disabled={isEdited}
          title={isEdited ? t("versions.saveBefore") : undefined} onClick={props.onManage}>{t("versions.manage")}</Button>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={props.onReset}
          disabled={!isEdited}>{globalT("common.actions.reset")}</Button>
        <Button variant="secondary" size="sm" onClick={props.onSaveDraft} disabled={!isEdited}>{t("versions.draft")}</Button>
        <Button size="sm" onClick={props.onSave} disabled={!isEdited && !hasDraft}>{t("versions.publish")}</Button>
      </div>
    </fieldset>
  );
}
