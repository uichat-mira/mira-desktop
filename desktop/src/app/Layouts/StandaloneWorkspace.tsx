import { Outlet } from "react-router-dom";
import { WindowChromeRegion } from "@/app/Layouts/WindowChromeRegion";

export default function StandaloneWorkspace() {
  return (
    <main className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-primary">
      <WindowChromeRegion className="w-full bg-surface-primary" />
      <div className="min-h-0 flex-1 overflow-auto">
        <Outlet />
      </div>
    </main>
  );
}
