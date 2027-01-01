declare global {
  interface Window {
    cloudAccount?: import("./shared/platform/cloudAccount").CloudAccountBridge;
    cloudServices?: import("./shared/platform/cloudServices").CloudServicesBridge;
    desktopRuntime?: {
      hostKind: "browser" | "electron";
      platform: string;
      isPackaged: boolean;
      backendUrl: string;
    };
    desktopSchedule?: {
      onOpen: (listener: (target: import("./shared/platform/desktopRuntime").ScheduleOpen) => void) => () => void;
    };
    desktopShell?: {
      openExternal: (url: string) => Promise<unknown>;
      syncScheduleSession?: (token: string | null) => Promise<void>;
    };
    desktopUserTerminal?: import("./shared/platform/desktopUserTerminal").DesktopUserTerminal;
    desktopWorkspaceFiles?: import("./shared/platform/desktopWorkspaceFiles").DesktopWorkspaceFilesBridge;
    desktopBrowser?: import("./shared/platform/desktopBrowser").DesktopBrowserBridge;
  }
}

export {};
