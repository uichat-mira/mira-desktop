"use client";

import { NavLink, useLocation, type To } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { type SettingsNavGroup, type SettingsNavigationItem, useSettingsNavigationItems } from "@/app/routes/settingsRoutes";

export function SettingsNavigation() {
  const { t } = useTranslation();
  const settingsNavigationItems = useSettingsNavigationItems();
  const groupedItems = useMemo(() => {
    const groups = new Map<SettingsNavGroup, SettingsNavigationItem[]>();

    for (const item of [...settingsNavigationItems].sort((left, right) => left.order - right.order)) {
      const current = groups.get(item.group) ?? [];
      current.push(item);
      groups.set(item.group, current);
    }

    return groups;
  }, [settingsNavigationItems]);

  const groups: { key: SettingsNavGroup; title: string }[] = [
    { key: "preferences", title: t("settings.navigation.preferencesGroup") },
    { key: "intelligence", title: t("settings.navigation.intelligenceGroup") },
    { key: "integration", title: t("settings.navigation.integrationGroup") },
  ];

  return (
    <nav
      aria-label={t("app.navigation.settings")}
      className="stable-scrollbar min-h-0 flex-1 space-y-6 overflow-x-hidden overflow-y-auto px-1 pb-2"
    >
      {groups.map(({ key, title }) => {
        const items = groupedItems.get(key);
        return items ? <SettingsNavigationGroup key={key} title={title} items={items} /> : null;
      })}
    </nav>
  );
}

function buildSettingsNavigationItemTarget(
  item: SettingsNavigationItem,
  pathname: string,
  search: string,
): To {
  if (
    item.preserveSearch &&
    search &&
    (pathname === item.to || pathname.startsWith(`${item.to}/`))
  ) {
    return {
      pathname: item.to,
      search,
    };
  }

  return item.to;
}

function SettingsNavigationGroup({
  title,
  items,
}: {
  title: string;
  items: SettingsNavigationItem[];
}) {
  const location = useLocation();

  return (
    <section className="space-y-1" aria-label={title}>
      <h2 className="px-3 pb-1 text-xs font-medium text-text-tertiary">
        {title}
      </h2>
      {items.map((item) => {
        const Icon = item.icon;

        return (
          <NavLink
            key={item.to}
            end={item.match === "exact"}
            to={buildSettingsNavigationItemTarget(item, location.pathname, location.search)}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-[10px] px-3 py-1.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-elevated ${
                isActive
                  ? "bg-surface-soft text-text-primary"
                  : "text-text-secondary hover:bg-surface-soft hover:text-text-primary"
              }`
            }
          >
            <Icon size={16} className="shrink-0" />
            <span className="truncate">{item.label}</span>
          </NavLink>
        );
      })}
    </section>
  );
}
