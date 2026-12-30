import { Star } from "lucide-react";
import { usePersonaAvatar } from "@/features/chat/components/PersonaAvatar";
import Badge from "@/shared/ui/Badge";
import { IconButton } from "@/shared/ui/Button";
import { UChatOverflowTooltip } from "@/shared/uchat/ui/UChatOverflowTooltip";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleRecord } from "../types";
import { getStatusLabel, isDraftStatus, statusTone } from "../utils";
import RoleAvatar from "./RoleAvatar";

interface RoleCardProps {
  role: RoleRecord;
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
  const caption = role.summary || role.tags.join(" · ");

  return (
    <div className={`mb-0.5 flex min-w-0 items-center rounded-ui-control pr-1 ${active ? "bg-primary/10" : "hover:bg-primary/5"}`}>
      <button type="button" onClick={onSelect} aria-pressed={active}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-ui-control py-2.5 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/30">
        <RoleAvatar src={avatarSrc ?? packageAvatar} name={role.name} sizeClassName="size-9 shrink-0" />
        <div className="min-w-0 flex-1">
          <UChatOverflowTooltip text={role.name} placement="right">
            <div className="truncate text-sm font-medium text-text-primary">{role.name}</div>
          </UChatOverflowTooltip>
          {isDraftStatus(role.status) ? (
            <Badge variant={statusTone(role.status)}>{getStatusLabel(t, role.status)}</Badge>
          ) : caption && (
            <UChatOverflowTooltip text={caption} placement="right">
              <div className="truncate text-xs leading-5 text-text-secondary">{caption}</div>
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
