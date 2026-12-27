import { useState } from "react";
import { Check, MessagesSquare, X } from "lucide-react";
import { Button, IconButton } from "@/shared/ui/Button";
import Drawer from "@/shared/ui/Drawer";
import { TextInput } from "@/shared/ui/Input";
import SegmentedTabs from "@/shared/ui/SegmentedTabs";
import { limits, useRolePreferences, type Mode } from "../hooks/useRolePreferences";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

interface Props {
  role: { id: string; name: string };
  onClose: () => void;
}

export default function RolePreferencesDrawer({ role, onClose }: Props) {
  const t = useRoleTranslation();
  const { draft, status, busy, hasSavedValues, canSave, save, edit, retry } = useRolePreferences(role.id);
  const [confirm, setConfirm] = useState(false);

  function field(key: keyof typeof limits) {
    if (!draft) return null;
    const label = t(`preferences.${key}`);
    const over = draft[key].trim().length > limits[key];
    return (
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <TextInput
            label={label}
            placeholder={t(`preferences.examples.${key}`)}
            value={draft[key]}
            onChange={value => edit({ [key]: value })}
            error={over ? t("preferences.limit", { count: limits[key] }) : undefined}
          />
        </div>
        <IconButton
          className="mt-8"
          disabled={!draft[key]}
          ariaLabel={t("preferences.clear", { field: label })}
          onClick={() => edit(key === "nickname" ? { mode: "inherit", nickname: "" } : { [key]: "" })}
        >
          <X className="h-4 w-4" />
        </IconButton>
      </div>
    );
  }

  return (
    <Drawer
      open
      width={480}
      onClose={() => { if (status !== "saving") onClose(); }}
      closeLabel={t("preferences.close")}
      header={
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 font-semibold text-text-primary">
            <MessagesSquare className="h-4 w-4 shrink-0 text-icon-secondary" />
            {t("preferences.title")}
            <span className="min-w-0 truncate text-sm font-normal text-text-secondary">{role.name}</span>
          </h2>
          <p className="text-xs leading-5 text-text-secondary">{t("preferences.scope")}</p>
        </div>
      }
      footer={draft && (
        <div className="w-full space-y-2">
          {confirm ? (
            <>
              <p className="text-sm text-text-primary">{t("preferences.resetHint")}</p>
              <div className="flex justify-end gap-2">
                <Button size="sm" onClick={() => setConfirm(false)}>{t("preferences.cancel")}</Button>
                <Button size="sm" variant="primary" onClick={() => { setConfirm(false); void save(true); }}>
                  {t("preferences.confirm")}
                </Button>
              </div>
            </>
          ) : (
            <>
              {(status === "failed" || status === "conflict") && (
                <div role="alert" className="text-xs leading-5 text-danger">{t(`preferences.${status}`)}</div>
              )}
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setConfirm(true)} disabled={busy || !hasSavedValues}>
                  {t("preferences.reset")}
                </Button>
                <div role="status" className="ml-auto flex items-center gap-1 text-xs text-success-text">
                  {(status === "saved" || status === "restored") && <><Check className="h-4 w-4" />{t(`preferences.${status}`)}</>}
                </div>
                {status === "conflict" ? (
                  <Button size="sm" onClick={retry}>{t("preferences.reload")}</Button>
                ) : (
                  <Button variant="primary" size="sm" disabled={!canSave} onClick={() => void save()}>
                    {t(status === "saving" ? "preferences.saving" : "preferences.save")}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    >
      {status === "loading" && <p role="status" className="text-sm text-text-secondary">{t("preferences.loading")}</p>}
      {status === "loadFailed" && (
        <div role="alert" className="flex items-center gap-3 text-sm text-danger">
          {t("preferences.loadFailed")}
          <Button size="sm" onClick={retry}>{t("preferences.retry")}</Button>
        </div>
      )}
      {draft && (
        <fieldset disabled={busy || confirm} className="space-y-5">
          <div className="space-y-2">
            <p className="text-xs font-medium text-text-secondary">{t("preferences.address")}</p>
            <SegmentedTabs<Mode>
              value={draft.mode}
              items={(["inherit", "custom", "none"] as const).map(value => ({ value, label: t(`preferences.${value}`) }))}
              onChange={mode => edit({ mode })}
            />
            {draft.mode === "custom" && field("nickname")}
            {draft.mode === "none" && <p className="text-xs text-text-secondary">{t("preferences.noNickname")}</p>}
          </div>
          {field("selfName")}
          {field("tone")}
          {field("feedbackStyle")}
          <p className="text-xs leading-5 text-text-secondary">{t("preferences.hint")}</p>
        </fieldset>
      )}
    </Drawer>
  );
}
