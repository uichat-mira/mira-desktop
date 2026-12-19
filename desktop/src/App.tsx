import { Outlet, useLocation } from "react-router-dom";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";
import { useAuth } from "@/app/providers/AuthProvider";
import { getDesktopRuntime } from "@/shared/platform/desktopRuntime";

function App() {
  const location = useLocation();
  const runtime = getDesktopRuntime();
  const { session, isCheckingSession } = useAuth();
  const usesAuthenticatedWindowShell =
    Boolean(session) &&
    !isCheckingSession &&
    location.pathname !== "/login" &&
    !location.pathname.startsWith("/oauth/authorize");

  return (
    <div
      className="relative flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden"
      data-mira-window-platform={runtime.hostKind === "electron" ? runtime.platform : "browser"}
    >
      <WindowChromeRegion
        variant="global"
        className="w-full bg-surface-tertiary"
      />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {!usesAuthenticatedWindowShell ? (
          <WindowChromeRegion className="absolute inset-x-0 top-0 z-50" />
        ) : null}
        <Outlet />
      </div>
    </div>
  );
}

export default App;
