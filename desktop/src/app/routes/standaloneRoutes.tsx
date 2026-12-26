import AtlasPage from "@/features/Extensions/Connectors/components/AtlasPage";
import WenshuPage from "@/features/Extensions/Connectors/components/wenshu/WenshuPage";
import { Navigate } from "react-router-dom";
import About from "@/features/Help/About/index";
import DevelopmentSettings from "@/features/Help/Development/index";
import { DEVELOPMENT_TABS } from "@/features/Help/Development/tabs";
import CapabilitiesPage from "@/features/Extensions/Capabilities/index";
import ConnectorsPage from "@/features/Extensions/Connectors/index";
import StandaloneWorkspace from "@/app/Layouts/StandaloneWorkspace";
import RemoteAccessSettings from "@/features/MobileAccess/RemoteAccess/index";
import CloudAccountPage from "@/features/MobileAccess/CloudAccount/index";
import SkillsPage from "@/features/Extensions/Skills/index";
import AtlasWorkbench from "@/features/Atlas/index";

export const standaloneRoutes = [
  {
    path: "mobile-access",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="cloud-account" replace /> },
      { path: "cloud-account", element: <CloudAccountPage /> },
      { path: "remote-access", element: <RemoteAccessSettings /> },
    ],
  },
  {
    path: "atlas",
    element: <StandaloneWorkspace />,
    children: [{ index: true, element: <AtlasWorkbench /> }],
  },
  {
    path: "help",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="about" replace /> },
      { path: "about", element: <About /> },
      {
        path: "development",
        element: <DevelopmentSettings />,
        children: [
          { index: true, element: <Navigate to={DEVELOPMENT_TABS[0].path} replace /> },
          ...DEVELOPMENT_TABS.map(({ path, Page }) => ({ path, element: <Page /> })),
        ],
      },
    ],
  },
  {
    path: "extensions",
    element: <StandaloneWorkspace />,
    children: [
      { index: true, element: <Navigate to="capabilities" replace /> },
      { path: "capabilities", element: <CapabilitiesPage /> },
      { path: "connectors", element: <ConnectorsPage /> },
      { path: "connectors/atlas", element: <AtlasPage /> },
      { path: "connectors/wenshu/:format?", element: <WenshuPage /> },
      { path: "mcp", element: <Navigate to="/extensions/connectors" replace /> },
      { path: "skills", element: <SkillsPage /> },
      { path: "tools", element: <Navigate to="/extensions/capabilities" replace /> },
    ],
  },
];
