import { useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { createChatWorkspace, type ChatWorkspace } from "@/shared/api/thread";
import { getDesktopRuntime } from "@/shared/platform/desktopRuntime";
import { Button, Modal, TextInput } from "@/shared/ui";
import { isValidWorkspaceRootPath } from "../core/runtimePolicies";

export function CreateWorkspaceDialog({
  onCreated,
  onClose,
}: {
  onCreated: (workspace: ChatWorkspace) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [path, setPath] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  // Repeated submit events can arrive before React disables the button.
  const inFlight = useRef(false);
  const [failed, setFailed] = useState(false);

  const trimmedName = name.trim();
  const rootPath = path.trim();
  const pathError = !rootPath
    ? "chat.sidebar.workspaceRootPathRequired"
    : !isValidWorkspaceRootPath(rootPath, getDesktopRuntime().platform)
      ? "chat.sidebar.workspaceRootPathInvalid"
      : undefined;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (inFlight.current) return;
    setSubmitted(true);
    setFailed(false);
    if (!trimmedName || pathError) return;

    inFlight.current = true;
    setSaving(true);
    let workspace: ChatWorkspace;
    try {
      workspace = await createChatWorkspace({ name: trimmedName, rootPath });
    } catch {
      inFlight.current = false;
      setSaving(false);
      setFailed(true);
      return;
    }
    onCreated(workspace);
  };

  return (
    <Modal
      open
      title={t("chat.sidebar.workspaceCreate")}
      footer={null}
      closable={!saving}
      onClose={onClose}
    >
      <form className="space-y-4" onSubmit={submit} aria-busy={saving}>
        <TextInput
          label={t("chat.sidebar.workspaceName")}
          value={name}
          onChange={setName}
          disabled={saving}
          placeholder={t("chat.sidebar.workspaceNamePlaceholder")}
          error={submitted && !trimmedName ? t("chat.sidebar.workspaceNameRequired") : undefined}
        />
        <TextInput
          label={t("chat.sidebar.workspaceRootPath")}
          value={path}
          onChange={setPath}
          disabled={saving}
          placeholder={t("chat.sidebar.workspaceRootPathPlaceholder")}
          error={submitted && pathError ? t(pathError) : undefined}
        />
        {failed && (
          <p role="alert" className="text-sm text-danger-text">
            {t("chat.sidebar.workspaceCreateFailed")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t("common.actions.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {t("chat.sidebar.workspaceCreate")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
