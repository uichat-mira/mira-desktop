import { useState } from "react";
import { Import, Library, Plus } from "lucide-react";
import { useAuth } from "@/app/providers/AuthProvider";
import { Button, IconButton } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Input";
import { message } from "@/shared/ui/Message";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleRecord } from "../types";
import RoleCard, { type LibraryRole } from "./RoleCard";
import RoleSectionTitle from "./RoleSectionTitle";

interface RoleListProps {
  roles: RoleRecord[];
  builtins?: LibraryRole[];
  builtinError?: boolean;
  onRetryBuiltins?: () => void;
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
  if (raw === null) return new Set<string>();
  let ids: unknown;
  try {
    ids = JSON.parse(raw);
  } catch {
    return null;
  }
  return Array.isArray(ids) && ids.every(id => typeof id === "string") ? new Set<string>(ids) : null;
}

function LibraryPane({
  roles, builtins = [], builtinError, onRetryBuiltins, isLoading, selectedRoleId, avatarSrcMap, onSelectRoleId,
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
      // Repair invalid data only on an explicit edit. Storage access errors still abort the write.
      const next = readFavorites(storageKey) ?? new Set(favorites);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      localStorage.setItem(storageKey, JSON.stringify([...next]));
      setFavorites(next);
    } catch {
      message.error(t("library.failed"));
    }
  }

  const needle = query.trim().toLowerCase();
  const catalog = [...roles, ...builtins];
  const visible = needle ? catalog.filter(role =>
    [role.name, role.summary, ...role.tags].some(value => value.toLowerCase().includes(needle)),
  ) : catalog;
  const official = new Set(builtins.map(role => role.id));
  const groups = ["library.favorites", "list.title", "transfer.builtins"] as const;

  return (
    <fieldset disabled={disabled} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden pr-3">
      <div className="pb-2">
        <div className="mb-3 flex h-8 items-center justify-between gap-2">
          <RoleSectionTitle icon={Library} title={t("library.title")} />
          <div className="flex shrink-0 items-center gap-1">
            <IconButton ariaLabel={t("actions.import")} title={t("actions.import")}
              size="xs" styleType="ghost" onClick={onImport}>
              <Import className="size-4" />
            </IconButton>
            <IconButton ariaLabel={t("actions.new")} title={t("actions.new")}
              size="xs" styleType="ghost" onClick={() => { setQuery(""); onNewRole(); }}>
              <Plus className="size-4" />
            </IconButton>
          </div>
        </div>
        <TextInput type="search" compact ariaLabel={t("library.search")}
          placeholder={t("library.search")} value={query} onChange={setQuery} />
      </div>
      <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto pb-2">
        {!favorites && <p className="px-2 py-1 text-xs text-danger-text" role="alert">{t("library.failed")}</p>}
        {!isLoading && !visible.length && (
          <p className="px-2 py-6 text-center text-sm text-text-secondary" role="status">
            {t(catalog.length ? "library.noResults" : "list.empty")}
          </p>
        )}
        {groups.flatMap(key => {
          const favorite = key === "library.favorites";
          const group = visible.filter(role => {
            if (favorites?.has(role.id)) return favorite;
            return key === (official.has(role.id) ? "transfer.builtins" : "list.title");
          });
          if (!group.length) return [];
          return [
            <h3 key={key} className="px-3 pb-1.5 pt-3 text-xs text-text-tertiary">
              {t(key)}
            </h3>,
            ...group.map(role => (
              <RoleCard key={role.id} role={role} active={role.id === selectedRoleId}
                favorite={favorite} onToggleFavorite={() => toggle(role.id)}
                onSelect={() => onSelectRoleId(role.id)}
                avatarSrc={role.avatarId ? avatarSrcMap.get(role.avatarId) : null} />
            )),
          ];
        })}
        {builtinError && (
          <div role="alert" className="px-2 py-2 text-xs text-danger-text">
            {t("transfer.unavailable")}
            <Button variant="link" size="sm" onClick={onRetryBuiltins} className="ml-1">{t("transfer.reload")}</Button>
          </div>
        )}
      </div>
    </fieldset>
  );
}
