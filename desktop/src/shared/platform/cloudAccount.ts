export interface CloudAccountView {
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
}

export interface CloudAccountBridge {
  status: () => Promise<CloudAccountView>;
  setLocalSession: (localAccessToken: string | null) => Promise<void>;
  retrySession: (localAccessToken: string) => Promise<CloudAccountView>;
  signIn: (localAccessToken: string, reenroll?: boolean) => Promise<CloudAccountView>;
  readHostPolicy: (localAccessToken: string) =>
    Promise<{ scopes: string[]; revision: number }>;
  updateHostPolicy: (scopes: string[], revision: number, localAccessToken: string) => Promise<CloudAccountView>;
  cancelSignIn: (localAccessToken: string) => Promise<CloudAccountView>;
  enableRelay: (scopes: string[], localAccessToken: string) => Promise<CloudAccountView>;
  disableRelay: (localAccessToken: string) => Promise<CloudAccountView>;
  resetLocalCredentials: (localAccessToken: string) => Promise<CloudAccountView>;
  signOut: (localAccessToken: string) => Promise<CloudAccountView>;
  subscribe: (listener: (state: CloudAccountView) => void) => () => void;
}

export function getCloudAccount() {
  return globalThis.window?.cloudAccount;
}
