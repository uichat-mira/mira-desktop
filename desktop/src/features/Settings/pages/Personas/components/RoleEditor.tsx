import type { ReactNode } from "react";
import { Bot, ClipboardList, ChevronRight, MessagesSquare, UserRoundPen } from "lucide-react";
import { useTranslation } from "react-i18next";
import AvatarPicker, { type AvatarPickerOption } from "@/shared/ui/AvatarPicker";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import TagInput from "@/shared/ui/TagInput";
import type { RoleField, RoleLlmProfile } from "../types";
import { FIELD_META, ROLE_FIELDS } from "../constants";
import { summarizeField } from "../utils";
import RoleSectionTitle from "./RoleSectionTitle";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import RoleLlmProfileCard from "./RoleLlmProfileCard";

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
  return (
    <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <RoleSectionTitle icon={UserRoundPen} title={t("editor.title")} />
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" className="gap-1.5" onClick={props.onOpenPreferences}>
            <MessagesSquare className="size-4" />{t("preferences.title")}
          </Button>
          <Button variant="secondary" size="sm" className="gap-1.5" onClick={props.onPreviewOpen}>
            <Bot className="size-4" />{t("actions.preview")}
          </Button>
        </div>
      </div>
      <div className="@container stable-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-5 pt-3">
        {props.toolbar}
        <div className="grid min-w-0 items-start gap-3 @xl:grid-cols-2">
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
        {props.isCoreContentEmpty && (
          <p className="text-xs leading-5 text-warning-text">{t("form.coreContentEmpty")}</p>
        )}
        <section className="space-y-3">
          <RoleSectionTitle icon={ClipboardList} title={t("fields.title")} />
          <div className="grid gap-x-6 @2xl:grid-cols-2">
            {ROLE_FIELDS.map(field => {
              const Icon = FIELD_META[field].icon;
              return (
                <button key={field} type="button" onClick={() => props.onOpenFieldDrawer(field)}
                  className="flex min-w-0 items-center gap-3 border-b border-border px-1 py-3 text-left transition-colors hover:bg-surface-secondary">
                  <Icon className="size-4 shrink-0 text-icon-secondary" />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block truncate text-sm font-medium text-text-primary">{t("form." + field)}</span>
                    <span className="block truncate text-xs text-text-secondary">{summarizeField(draftValues[field], t("fields.empty"))}</span>
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-icon-secondary" />
                </button>
              );
            })}
          </div>
        </section>
        <section className="grid gap-2">
          <span className="text-xs text-text-secondary">{t("versions.local")}</span>
          <RoleLlmProfileCard profile={props.draftLlmProfile} onClick={props.onOpenLlmProfileDrawer} />
        </section>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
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
