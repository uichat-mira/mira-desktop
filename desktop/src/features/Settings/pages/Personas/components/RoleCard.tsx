import { Star } from "lucide-react";
import { usePersonaAvatar } from "@/features/chat/components/PersonaAvatar";
import Badge from "@/shared/ui/Badge";
import { IconButton } from "@/shared/ui/Button";
import { UChatOverflowTooltip } from "@/shared/uchat/ui/UChatOverflowTooltip";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleRecord } from "../types";
import { getStatusLabel, isDraftStatus, statusTone } from "../utils";
import RoleAvatar from "./RoleAvatar";

export type LibraryRole = Pick<RoleRecord, "id" | "name" | "summary" | "tags" | "avatarId" | "status">;

interface RoleCardProps {
  role: LibraryRole;
  active: boolean;
  avatarSrc?: string | null;
  onSelect: () => void;
  favorite: boolean;
  onToggleFavorite: () => void;
}

export default function RoleCard({
  role, active, avatarSrc, onSelect, favorite, onToggleFavorite,
}: RoleCardProps) {
  const t = useRoleTranslation();
  const packageAvatar = usePersonaAvatar(avatarSrc ? undefined : role.avatarId);
  const label = t(favorite ? "library.unfavorite" : "library.favorite", { name: role.name });
  const caption = role.summary?.trim() || role.tags?.join(" · ");

  return (
    <div className={`flex min-w-0 items-center border-b border-b-border border-l-2 pr-1 transition-colors ${active ? "border-l-primary bg-surface-soft" : "border-l-transparent hover:bg-surface-secondary"}`}>
      <button type="button" onClick={onSelect} aria-pressed={active} aria-label={role.name} aria-description={caption || undefined}
        className="grid min-w-0 flex-1 grid-cols-[28px_minmax(0,1fr)] items-center gap-2.5 py-2 pl-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/30">
        <RoleAvatar src={avatarSrc ?? packageAvatar} name={role.name} sizeClassName="size-7 shrink-0" />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-1">
            <UChatOverflowTooltip text={role.name} placement="right">
              <div className="min-w-0 truncate text-sm font-medium text-text-primary">{role.name}</div>
            </UChatOverflowTooltip>
            {isDraftStatus(role.status) && (
              <Badge className="shrink-0" variant={statusTone(role.status)}>{getStatusLabel(t, role.status)}</Badge>
            )}
          </div>
          {caption && (
            <UChatOverflowTooltip text={caption} placement="right">
              <div className="truncate text-xs leading-4 text-text-secondary">{caption}</div>
            </UChatOverflowTooltip>
          )}
        </div>
      </button>
      <IconButton size="xs" ariaLabel={label} title={label} className="shrink-0" onClick={onToggleFavorite}>
        <Star className={favorite ? "size-3.5 fill-current text-warning-text" : "size-3.5 text-icon-tertiary"} />
      </IconButton>
    </div>
  );
}
