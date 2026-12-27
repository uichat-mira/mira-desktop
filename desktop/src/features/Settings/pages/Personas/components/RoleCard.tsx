import { usePersonaAvatar } from "@/features/chat/components/PersonaAvatar";
import Badge from "@/shared/ui/Badge";
import { UChatOverflowTooltip } from "@/shared/uchat/ui/UChatOverflowTooltip";
import type { RoleRecord } from "../types";
import { getStatusLabel, isDraftStatus, statusTone } from "../utils";
import RoleAvatar from "./RoleAvatar";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

interface RoleCardProps {
  role: RoleRecord;
  active: boolean;
  avatarSrc?: string | null;
  onSelect: () => void;
}

export default function RoleCard({
  role,
  active,
  avatarSrc,
  onSelect,
}: RoleCardProps) {
  const t = useRoleTranslation();
  const packageAvatar = usePersonaAvatar(avatarSrc ? undefined : role.avatarId);
  const showDraftBadge = isDraftStatus(role.status);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={`w-full border-b border-border px-3.5 py-3 text-left transition-colors last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/20 ${
        active
          ? "bg-primary/5"
          : "bg-transparent hover:bg-surface-secondary"
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="flex w-12 shrink-0 flex-col items-center gap-2">
          <RoleAvatar
            src={avatarSrc ?? packageAvatar}
            name={role.name}
            sizeClassName="h-10 w-10 shrink-0"
          />
          {showDraftBadge ? (
            <Badge variant={statusTone(role.status)}>
              {getStatusLabel(t, role.status)}
            </Badge>
          ) : null}
        </div>
        <div className="min-w-0 flex-1">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-text-primary">
              {role.name}
            </div>
            <UChatOverflowTooltip text={role.summary} placement="right">
              <div className="mt-1 line-clamp-2 text-xs leading-5 text-text-secondary">
                {role.summary}
              </div>
            </UChatOverflowTooltip>
          </div>
        </div>
      </div>

      {role.tags.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5 pl-15">
        {role.tags.slice(0, 3).map((tag) => (
          <Badge key={tag} variant="neutral">
            {tag}
          </Badge>
        ))}
      </div>}
    </button>
  );
}
