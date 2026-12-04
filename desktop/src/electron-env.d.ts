import type {
  DesktopBrowserReservation,
  DesktopBrowserState,
} from "./shared/platform/desktopBrowser";

declare global {
  interface Window {
    cloudAccount?: {
      status: () => Promise<{
        status: "signed_out" | "signed_in" | "checking" | "authorizing" | "unavailable" | "rejected" | "setup_failed";
        account: { id: string; username: string } | null;
        hostId: string | null;
        scopes: string[];
        expiresAt: string | null;
        permissionsConfigured: boolean;
        localOwnerBound?: boolean;
        canResetCredentials?: boolean;
        canReenroll?: boolean;
        message: string;
      }>;
      signIn: (scopes: string[], localAccessToken: string, reenroll?: boolean) => Promise<unknown>;
      readHostPolicy: (localAccessToken: string) =>
        Promise<{ scopes: string[]; revision: number }>;
      updateHostPolicy: (scopes: string[], revision: number, localAccessToken: string) =>
        ReturnType<NonNullable<Window["cloudAccount"]>["status"]>;
      cancelSignIn: () => Promise<unknown>;
      retryHostSetup: () => Promise<unknown>;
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
    desktopShell?: {
      openExternal: (url: string) => Promise<unknown>;
    };
    desktopBrowser?: {
      acquire: () => Promise<DesktopBrowserReservation>;
      release: (lease: string) => Promise<boolean>;
      navigate: (lease: string, url: string) => Promise<boolean>;
      goBack: (lease: string) => Promise<boolean>;
      goForward: (lease: string) => Promise<boolean>;
      reload: (lease: string) => Promise<boolean>;
      stop: (lease: string) => Promise<boolean>;
      present: (
        lease: string,
        bounds: import("./shared/platform/desktopBrowser").DesktopBrowserBounds,
      ) => Promise<boolean>;
      hide: (lease: string) => Promise<boolean>;
      getState: (lease: string) => Promise<DesktopBrowserState>;
      subscribe: (
        lease: string,
        listener: (state: DesktopBrowserState) => void,
      ) => () => void;
      onOpenRequested: (
        lease: string,
        listener: (url: string) => void,
      ) => () => void;
    };
    chujieNative?: {
      downloadBrowserExtension: () => Promise<unknown>;
      installNativeMessagingHost: () => Promise<unknown>;
      getNativeMessagingHostStatus: () => Promise<{
        status: "installed" | "not_installed" | "repair_needed" | "unsupported";
        installed: boolean;
        reason?: string;
      }>;
      uninstallNativeMessagingHost: () => Promise<unknown>;
    };
  }
}

export {};
