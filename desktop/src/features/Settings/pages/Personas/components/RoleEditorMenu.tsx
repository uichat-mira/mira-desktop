import { Download, Ellipsis, RotateCcw, Settings2, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import DropdownMenu from "@/shared/ui/DropdownMenu";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

interface Props {
  busy: boolean;
  isEdited?: boolean;
  onManage?: () => void;
  onOpenLlmProfile?: () => void;
  onExport?: () => void;
  onReset?: () => void;
}

export default function RoleEditorMenu({ busy, isEdited, onManage, onOpenLlmProfile, onExport, onReset }: Props) {
  const t = useRoleTranslation();
  const { t: globalT } = useTranslation();
  const items = [
    { id: "model", action: onOpenLlmProfile, label: t("llmProfile.title"), leadingIcon: <SlidersHorizontal className="size-4" /> },
    { id: "export", action: onExport, label: t("versions.export"), leadingIcon: <Download className="size-4" /> },
    {
      id: "manage", action: onManage, label: t("versions.manage"), leadingIcon: <Settings2 className="size-4" />,
      disabled: isEdited, title: isEdited ? t("versions.saveBefore") : undefined,
    },
    { id: "reset", action: onReset, label: globalT("common.actions.reset"), leadingIcon: <RotateCcw className="size-4" />, disabled: !isEdited },
  ].filter(item => item.action);
  if (!items.length) return null;

  const label = globalT("common.actions.more");
  return (
    <DropdownMenu align="end" items={items} key={String(busy)}
      trigger={
        <button type="button" disabled={busy} aria-label={label} title={label}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-ui-control text-icon-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30">
          <Ellipsis className="size-4" />
        </button>
      }
      onSelect={item => items.find(entry => entry.id === item.id)?.action?.()} />
  );
}
