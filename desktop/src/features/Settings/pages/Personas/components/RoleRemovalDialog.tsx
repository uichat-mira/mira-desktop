import { useState } from "react";
import { useTranslation } from "react-i18next";
import { uninstallRole } from "@/shared/api/roleLifecycle";
import type { RoleSummary } from "@/shared/api/roles";
import { Button } from "@/shared/ui/Button";
import { Modal, useModalDismissLock } from "@/shared/ui/Modal";
import { useRolePreferences } from "../hooks/useRolePreferences";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

type Target = Pick<RoleSummary, "id" | "name" | "generation">;

export function showRoleRemoval(role: Target, onRemoved: () => void, title: string) {
  const close = () => Modal.close(key);
  const key = Modal.show({
    title, width: 500, maskClosable: false, footer: null,
    content: <RoleRemovalDialog role={role} onRemoved={onRemoved} close={close} />,
  });
}

function RoleRemovalDialog({ role, onRemoved, close }: {
  role: Target; onRemoved: () => void; close: () => void;
}) {
  const t = useRoleTranslation();
  const { t: globalT } = useTranslation();
  const { status, revision, hasSavedValues, retry } = useRolePreferences(role.id);
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const saving = state === "saving";
  useModalDismissLock(saving);

  async function remove(choice: "keep" | "clear") {
    if (revision === undefined || saving) return;
    setState("saving");
    try {
      await uninstallRole(role.id, role.generation, revision, choice);
    } catch {
      setState("failed");
      return;
    }
    close();
    onRemoved();
  }

  return (
    <div className="space-y-4">
      <p className="text-sm leading-6 text-text-secondary">
        {status === "loadFailed" ? t("preferences.loadFailed") : revision === undefined
          ? t("preferences.loading")
          : t(hasSavedValues ? "deleteModal.choose" : "deleteModal.description", { name: role.name })}
      </p>
      {state === "failed" && <p role="alert" className="text-sm text-danger-text">{t("deleteModal.failed")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={close} disabled={saving}>{globalT("common.actions.cancel")}</Button>
        {status === "loadFailed" && <Button size="sm" onClick={retry}>{t("preferences.retry")}</Button>}
        {hasSavedValues && (
          <Button size="sm" onClick={() => void remove("keep")} disabled={saving}>{t("deleteModal.keep")}</Button>
        )}
        {revision !== undefined && (
          <Button size="sm" variant="danger" onClick={() => void remove("clear")} disabled={saving}>
            {t(hasSavedValues ? "deleteModal.clear" : "deleteModal.confirm")}
          </Button>
        )}
      </div>
    </div>
  );
}
