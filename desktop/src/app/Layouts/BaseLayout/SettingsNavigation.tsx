"use client";

import { NavLink, useLocation, type To } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import Divider from "@/shared/ui/Divider";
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

  const navGroupTitles: Partial<Record<SettingsNavGroup, string>> = {
    basic: t("settings.navigation.basicConfig"),
    knowledge: t("settings.navigation.knowledgeGroup"),
    app: t("settings.navigation.appGroup"),
    integration: t("settings.navigation.integrationGroup"),
    other: t("settings.navigation.otherGroup"),
  };

  const orderedGroups: SettingsNavGroup[] = ["general", "basic", "knowledge", "app", "integration", "other"];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="stable-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {orderedGroups.map((group, index) => {
          const items = groupedItems.get(group) ?? [];

          if (items.length === 0) {
            return null;
          }

          return (
            <div key={group}>
              {index > 0 ? <Divider /> : null}
              <SettingsNavigationGroup
                title={navGroupTitles[group]}
                items={items}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function isSettingsNavigationItemActive(item: SettingsNavigationItem, pathname: string) {
  if (item.match === "prefix") {
    return pathname === item.to || pathname.startsWith(`${item.to}/`);
  }

  return pathname === item.to;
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
  title?: string;
  items: SettingsNavigationItem[];
}) {
  const location = useLocation();

  return (
    <div className="space-y-1">
      {title ? (
        <div className="px-2 pb-1 text-[12px] font-medium text-text-tertiary">
          {title}
        </div>
      ) : null}
      {items.map((item) => {
        const Icon = item.icon;

        return (
          <NavLink
            key={item.to}
            to={buildSettingsNavigationItemTarget(item, location.pathname, location.search)}
            className={() =>
              `flex items-center gap-3 rounded-[10px] px-3 py-1.5 text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-elevated ${
                isSettingsNavigationItemActive(item, location.pathname)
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
    </div>
  );
}
