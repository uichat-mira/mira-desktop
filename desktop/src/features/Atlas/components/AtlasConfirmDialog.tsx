import { useTranslation } from "react-i18next";
import ConfirmDialog from "@/shared/ui/ConfirmDialog";
import { ModalShell } from "@/shared/ui/Modal";

export function AtlasConfirmDialog({
  open,
  title,
  description,
  tone = "danger",
  loading = false,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  tone?: "default" | "warning" | "danger";
  loading?: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <ModalShell
      open={open}
      width={460}
      footer={null}
      showCloseButton={false}
      maskClosable={false}
      enableEscapeClose={!loading}
      onClose={onCancel}
    >
      <ConfirmDialog
        title={title}
        description={description}
        tone={tone}
        loading={loading}
        confirmText={t("atlas.common.confirm")}
        cancelText={t("atlas.common.cancel")}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    </ModalShell>
  );
}
