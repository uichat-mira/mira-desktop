import { lazyPage } from "./lazyPage";
import { Navigate, type RouteObject } from "react-router-dom";
import { DEVELOPMENT_TABS } from "@/features/Help/Development/tabs";
import StandaloneWorkspace from "@/app/Layouts/StandaloneWorkspace";

export const standaloneRoutes: RouteObject[] = [
  {
    path: "mira-id",
    element: <StandaloneWorkspace />,
    children: [{ index: true, ...lazyPage(() => import("@/features/MobileAccess/CloudAccount/index")) }],
  },
  {
    path: "mobile-access",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="remote-access" replace /> },
      { path: "cloud-account", element: <Navigate to="/mira-id" replace /> },
      { path: "remote-access", ...lazyPage(() => import("@/features/MobileAccess/RemoteAccess/index")) },
    ],
  },
  {
    path: "atlas",
    element: <StandaloneWorkspace />,
    children: [{ index: true, ...lazyPage(() => import("@/features/Atlas/index")) }],
  },
  {
    path: "help",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="about" replace /> },
      { path: "about", ...lazyPage(() => import("@/features/Help/About/index")) },
      {
        path: "development",
        ...lazyPage(() => import("@/features/Help/Development/index")),
        children: [
          { index: true, element: <Navigate to={DEVELOPMENT_TABS[0].path} replace /> },
          ...DEVELOPMENT_TABS.map(({ path, load }) => ({ path, ...lazyPage(load) })),
        ],
      },
    ],
  },
  {
    path: "extensions",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="capabilities" replace /> },
      { path: "capabilities", ...lazyPage(() => import("@/features/Extensions/Capabilities/index")) },
      { path: "connectors", ...lazyPage(() => import("@/features/Extensions/Connectors/index")) },
      { path: "connectors/atlas", ...lazyPage(() => import("@/features/Extensions/Connectors/components/AtlasPage")) },
      { path: "connectors/wenshu/:format?", ...lazyPage(() => import("@/features/Extensions/Connectors/components/wenshu/WenshuPage")) },
      { path: "mcp", element: <Navigate to="/extensions/connectors" replace /> },
      { path: "skills", ...lazyPage(() => import("@/features/Extensions/Skills/index")) },
      { path: "tools", element: <Navigate to="/extensions/capabilities" replace /> },
    ],
  },
];
