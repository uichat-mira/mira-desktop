import { useState, type ReactNode } from "react";
import { Bot, ChevronUp, Download, History, MessagesSquare, Pencil, Settings2 } from "lucide-react";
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

const editorWidth = "mx-auto w-full max-w-[704px] px-[clamp(0.75rem,4%,1.5rem)]";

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
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="stable-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className={`${editorWidth} pb-5`}>
          <div className="relative isolate flex min-w-0 items-center gap-3 py-4">
            <StudioLandscape />
            <RoleAvatar name={props.draftName} src={avatar?.src}
              sizeClassName="size-16 shrink-0 ring-2 ring-surface-primary" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 title={props.draftName} className="line-clamp-2 min-w-0 [overflow-wrap:anywhere] font-serif text-2xl font-semibold text-text-primary">
                  {props.draftName || t("form.name")}
                </h2>
                <IconButton ariaLabel={toggleLabel} title={toggleLabel} aria-expanded={profileOpen}
                  size="sm" disabled={!!(props.formErrors.name || props.formErrors.summary)}
                  onClick={() => setEditingProfile(!editingProfile)}>
                  {profileOpen ? <ChevronUp className="size-4" /> : <Pencil className="size-4" />}
                </IconButton>
              </div>
              <p className="mt-1 line-clamp-2 [overflow-wrap:anywhere] text-sm text-text-secondary" title={props.draftSummary}>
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
          <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-secondary [overflow-wrap:anywhere]">
              {props.versionStatus}
            </div>
            <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1 [&>button]:gap-1.5 [&>button]:px-2">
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
        </div>
      </div>
      <div className="shrink-0 border-t border-border">
        <div className={`${editorWidth} flex flex-wrap items-center gap-y-1 py-2`}>
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" onClick={props.onOpenPreferences}>
              <MessagesSquare className="size-4" />{t("preferences.title")}
            </Button>
            <Button variant="ghost" size="sm" onClick={props.onPreviewOpen}>
              <Bot className="size-4" />{t("actions.preview")}
            </Button>
          </div>
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
            <Button variant="ghost" size="sm" onClick={props.onReset}
              disabled={!isEdited}>{globalT("common.actions.reset")}</Button>
            <Button variant="secondary" size="sm" onClick={props.onSaveDraft} disabled={!isEdited}>{t("versions.draft")}</Button>
            <Button variant="primary" size="sm" onClick={props.onSave} disabled={!isEdited && !hasDraft}>{t("versions.publish")}</Button>
          </div>
        </div>
      </div>
    </fieldset>
  );
}
