type MiraIdView = Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>;
declare global {
  interface Window {
    cloudAccount?: {
      syncSession: (token: string | null) => Promise<void>;
      status: (token: string) => Promise<{
        status: "signed_out" | "signed_in" | "checking" | "authorizing" | "unavailable" | "rejected";
        account: { id: string; username: string } | null;
        hostId: string | null;
        scopes: string[];
        expiresAt: string | null;
        permissionsConfigured: boolean;
        localOwnerBound?: boolean;
        canResetCredentials?: boolean;
        canReenroll?: boolean;
        relayBusy?: boolean;
        relayEnabled?: boolean;
        hasSession?: boolean;
        message: string;
      }>;
      signIn: (token: string, reenroll?: boolean) => Promise<MiraIdView>;
      readHostPolicy: (token: string) => Promise<{ scopes: string[]; revision: number }>;
      updateHostPolicy: (scopes: string[], revision: number, token: string) => Promise<MiraIdView>;
      enableRelay: (token: string, scopes: string[]) => Promise<MiraIdView>;
      disableRelay: (token: string) => Promise<MiraIdView>;
      refresh: (token: string) => Promise<MiraIdView>;
      listDevices: (token: string) => Promise<{ id: string; name: string; current: boolean; lastSeenAt: string | null }[]>;
      openPortal: (token: string) => Promise<void>;
      cancelSignIn: (token: string) => Promise<MiraIdView>;
      resetLocalCredentials: (token: string) => Promise<MiraIdView>;
      signOut: (token: string) => Promise<MiraIdView>;
      subscribe: (listener: () => void) => () => void;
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
