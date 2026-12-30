import { useState } from "react";
import { Import, Library, Plus } from "lucide-react";
import { useAuth } from "@/app/providers/AuthProvider";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { message } from "@/shared/ui/Message";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleRecord } from "../types";
import RoleCard from "./RoleCard";
import RoleSectionTitle from "./RoleSectionTitle";

interface RoleListProps {
  roles: RoleRecord[];
  isLoading?: boolean;
  selectedRoleId: string;
  avatarSrcMap: Map<string, string>;
  onSelectRoleId: (id: string) => void;
  onNewRole: () => void;
  onImport: () => void;
  disabled: boolean;
}

export default function RoleList(props: RoleListProps) {
  const { session } = useAuth();
  if (!session) return null;
  const storageKey = "mira:persona-favorites:" + session.user.id;
  return <LibraryPane key={storageKey} storageKey={storageKey} {...props} />;
}

function readFavorites(key: string) {
  const raw = localStorage.getItem(key);
  const ids: unknown = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) {
    throw Error("Invalid persona favorites");
  }
  return new Set<string>(ids);
}

function LibraryPane({
  roles, isLoading, selectedRoleId, avatarSrcMap, onSelectRoleId,
  onNewRole, onImport, disabled, storageKey,
}: RoleListProps & { storageKey: string }) {
  const t = useRoleTranslation();
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(() => {
    try {
      return readFavorites(storageKey);
    } catch {
      return null;
    }
  });

  function toggle(id: string) {
    try {
      const next = readFavorites(storageKey);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(storageKey, JSON.stringify([...next]));
      setFavorites(next);
    } catch {
      message.error(t("library.failed"));
    }
  }

  const needle = query.trim().toLowerCase();
  const visible = needle ? roles.filter(role =>
    [role.name, role.summary, ...role.tags].some(value => value.toLowerCase().includes(needle)),
  ) : roles;

  return (
    <fieldset disabled={disabled} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-surface-secondary px-2">
      <div className="space-y-3 px-1 py-3">
        <div className="flex items-center justify-between gap-2">
          <RoleSectionTitle icon={Library} title={t("library.title")} />
          <IconButton ariaLabel={t("actions.new")} title={t("actions.new")}
            size="xs" styleType="outline" onClick={() => { setQuery(""); onNewRole(); }}>
            <Plus className="size-4" />
          </IconButton>
        </div>
        <TextInput type="search" compact ariaLabel={t("library.search")}
          placeholder={t("library.search")} value={query} onChange={setQuery} />
      </div>
      <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto">
        {!favorites && <p className="px-2 py-1 text-xs text-danger-text" role="alert">{t("library.failed")}</p>}
        {!isLoading && !visible.length && (
          <p className="px-2 py-6 text-center text-sm text-text-secondary" role="status">
            {t(roles.length ? "library.noResults" : "list.empty")}
          </p>
        )}
        {[true, false].flatMap(favorite => {
          const group = visible.filter(role => !!favorites?.has(role.id) === favorite);
          if (!group.length) return [];
          return [
            <h3 key={"group:" + favorite} className="px-2 pb-1.5 pt-3 text-xs text-text-tertiary">
              {t(favorite ? "library.favorites" : "list.title")}
            </h3>,
            ...group.map(role => (
              <RoleCard key={role.id} role={role} active={role.id === selectedRoleId}
                favorite={favorite} onToggleFavorite={() => toggle(role.id)}
                onSelect={() => onSelectRoleId(role.id)}
                avatarSrc={role.avatarId ? avatarSrcMap.get(role.avatarId) : null} />
            )),
          ];
        })}
      </div>
      <div className="border-t border-border py-2">
        <Button variant="ghost" size="sm" className="max-w-full" onClick={onImport}>
          <Import className="size-4 shrink-0" /><span className="truncate">{t("actions.import")}</span>
        </Button>
      </div>
    </fieldset>
  );
}
