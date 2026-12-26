import { lazyPage } from "./lazyPage";
import type { RouteObject } from "react-router-dom";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Navigate } from "react-router-dom";
import type { LucideIcon } from "lucide-react";
import {
  Bot,
  MessagesSquare,
  Globe,
  Bolt,
  AudioLines,
  Server,
  SlidersHorizontal,
  UserRoundPen,
} from "lucide-react";
import RoleSettings from "@/features/Settings/pages/Personas/index";

export type SettingsNavGroup = "preferences" | "intelligence" | "integration";

export type SettingsNavMatchMode = "exact" | "prefix";

type SettingsRouteNavMeta = {
  labelKey: string;
  icon: LucideIcon;
  group: SettingsNavGroup;
  order: number;
  match?: SettingsNavMatchMode;
  preserveSearch?: boolean;
};

type SettingsRouteConfig = Pick<
  RouteObject,
  "element" | "lazy" | "ErrorBoundary" | "HydrateFallback"
> & {
  path: string;
  children?: SettingsRouteConfig[];
  nav?: SettingsRouteNavMeta;
};

export type SettingsNavigationItem = {
  label: string;
  icon: LucideIcon;
  to: string;
  group: SettingsNavGroup;
  order: number;
  match: SettingsNavMatchMode;
  preserveSearch: boolean;
};

const settingsRouteTree: SettingsRouteConfig[] = [
  {
    path: "general",
    ...lazyPage(() => import("@/features/Settings/pages/General/index")),
    nav: { labelKey: "settings.navigation.general", icon: Bolt, group: "preferences", order: 10 },
  },
  {
    path: "speech",
    ...lazyPage(() => import("@/features/Settings/pages/Speech")),
    nav: { labelKey: "settings.navigation.speech", icon: AudioLines, group: "preferences", order: 30 },
  },
  {
    path: "personalization",
    ...lazyPage(() => import("@/features/Settings/pages/Personalization/index")),
    nav: {
      labelKey: "settings.navigation.personalization",
      icon: SlidersHorizontal,
      group: "preferences",
      order: 20,
    },
  },
  {
    path: "providers",
    ...lazyPage(() => import("@/features/Settings/pages/ProviderSetting")),
    nav: { labelKey: "settings.navigation.providers", icon: Server, group: "intelligence", order: 10 },
  },
  {
    path: "agent",
    ...lazyPage(() => import("@/features/Settings/pages/Agent")),
    nav: { labelKey: "settings.navigation.agent", icon: Bot, group: "intelligence", order: 20 },
  },
  {
    path: "roles",
    element: <RoleSettings />,
    nav: { labelKey: "settings.navigation.roles", icon: UserRoundPen, group: "intelligence", order: 30 },
  },
  {
    path: "skills",
    element: <Navigate to="/extensions/skills" replace />,
  },
  {
    path: "mcp",
    element: <Navigate to="/extensions/connectors" replace />,
  },
  {
    path: "channels",
    ...lazyPage(() => import("@/features/Settings/pages/Integrations/Channels")),
    nav: { labelKey: "settings.navigation.channels", icon: MessagesSquare, group: "integration", order: 15 },
  },
  {
    path: "tools",
    element: <Navigate to="/extensions/capabilities" replace />,
  },
  {
    path: "browser",
    ...lazyPage(() => import("@/features/Settings/pages/Browser")),
    nav: { labelKey: "settings.navigation.browser", icon: Globe, group: "integration", order: 10 },
  },
];

function buildSettingsRouteObjects(routes: SettingsRouteConfig[]): RouteObject[] {
  return routes.map(({ nav: _nav, children, ...route }) => ({
    ...route,
    children: children ? buildSettingsRouteObjects(children) : undefined,
  }));
}

function buildSettingsNavigationItems(
  routes: SettingsRouteConfig[],
  translate: (key: string) => string,
  parentPath = "/settings",
): SettingsNavigationItem[] {
  return routes.flatMap((route) => {
    const currentPath = `${parentPath}/${route.path}`;
    const ownItem = route.nav
      ? [
          {
            label: translate(route.nav.labelKey),
            icon: route.nav.icon,
            to: currentPath,
            group: route.nav.group,
            order: route.nav.order,
            match: route.nav.match ?? "exact",
            preserveSearch: route.nav.preserveSearch ?? false,
          },
        ]
      : [];

    const childItems = route.children
      ? buildSettingsNavigationItems(route.children, translate, currentPath)
      : [];

    return [...ownItem, ...childItems];
  });
}

export const settingsRoutes = buildSettingsRouteObjects(settingsRouteTree);

// 设置侧边导航和实际路由共用同一份配置，后续扩展成多级菜单时不需要再维护第二套映射。
export const useSettingsNavigationItems = () => {
  const { t } = useTranslation();

  return useMemo(
    () => buildSettingsNavigationItems(settingsRouteTree, t),
    [t],
  );
};
