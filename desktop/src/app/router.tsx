import { createHashRouter, Navigate } from "react-router-dom";
import App from "../App";
import { GuestOnly } from "./route-guards/GuestOnly";
import { RequireAuth } from "./route-guards/RequireAuth";
import LoginPage from "../features/auth/pages/LoginPage";
import BaseLayout from "@/app/Layouts/BaseLayout";
import HomePage from "@/features/home/pages/HomePage";
import { RouteErrorBoundary } from "@/shared/ui/ErrorBoundary";
import { settingsRoutes } from "@/app/routes/settingsRoutes";
import { ChatApplicationStateBoundary } from "@/app/ChatApplicationStateBoundary";
import { lazyPage } from "./routes/lazyPage";
import { standaloneRoutes } from "./routes/standaloneRoutes";

export const router = createHashRouter([
  {
    path: "/",
    element: <App />,
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        element: <RequireAuth />,
        children: [
          {
            element: <ChatApplicationStateBoundary />,
            children: [
              { index: true, element: <HomePage /> },
              { path: "memory", ...lazyPage(() => import("@/features/memory/MemoryPage")) },
              { path: "schedules", ...lazyPage(() => import("@/features/schedules/ScheduleWorkspace")) },
              { path: "forge", ...lazyPage(() => import("@/features/forge/pages/CuixingPage")) },
              ...standaloneRoutes,
              ...(import.meta.env.DEV ? [
                // Keep old development windows on the live UChat surface.
                { path: "agent-team", element: <Navigate to="/chat" replace /> },
                { path: "chat/team-preview", element: <Navigate to="/chat" replace /> },
              ] : []),
              {
                path: "chat",
                element: <BaseLayout />,
              },
              {
                path: "settings",
                element: <BaseLayout />,
                children: settingsRoutes,
              },
            ],
          },
        ],
      },
      {
        element: <GuestOnly />,
        children: [{ path: "login", element: <LoginPage /> }],
      },
    ],
  },
]);
