declare global {
  interface Window {
    cloudAccount?: {
      status: () => Promise<{
        status: "signed_out" | "signed_in" | "checking" | "authorizing" | "unavailable" | "rejected";
        account: { id: string; username: string } | null;
        hostId: string | null;
        scopes: string[];
        expiresAt: string | null;
        permissionsConfigured: boolean;
        relayBusy?: boolean;
        localOwnerBound?: boolean;
        canResetCredentials?: boolean;
        canReenroll?: boolean;
        message: string;
      }>;
      signIn: (localAccessToken: string, reenroll?: boolean) => Promise<unknown>;
      readHostPolicy: (localAccessToken: string) =>
        Promise<{ scopes: string[]; revision: number }>;
      updateHostPolicy: (scopes: string[], revision: number, localAccessToken: string) =>
        ReturnType<NonNullable<Window["cloudAccount"]>["status"]>;
      cancelSignIn: () => Promise<unknown>;
      enableRelay: (scopes: string[], localAccessToken: string) =>
        ReturnType<NonNullable<Window["cloudAccount"]>["status"]>;
      disableRelay: (localAccessToken: string) =>
        ReturnType<NonNullable<Window["cloudAccount"]>["status"]>;
      resetLocalCredentials: () => Promise<unknown>;
      signOut: () => Promise<unknown>;
      subscribe: (listener: (state: Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>) => void) => () => void;
    };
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
