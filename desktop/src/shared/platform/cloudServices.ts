export interface CloudService {
  key: string;
  serviceId: string;
  name: string;
  scopes: string[];
  enabled: boolean;
  allowAgent: boolean;
  state: "idle" | "queued" | "discovering" | "ready" | "failed";
  tools: string[];
}

export interface CloudApplication {
  appId: string;
  name: string;
  origin: string;
  iconKey: string | null;
  services: CloudService[];
}

export interface CloudCatalog {
  phase: "hidden" | "loading" | "ready" | "unavailable";
  apps: CloudApplication[];
  conflicts: number;
}

export type CloudServiceAction = "enable" | "disable" | "allow" | "deny" | "retry";

export interface CloudServicesBridge {
  status(token: string): Promise<CloudCatalog>;
  refresh(token: string): Promise<void>;
  change(token: string, key: string, action: CloudServiceAction): Promise<void>;
  brand(token: string, appId: string): Promise<string | null>;
  subscribe(listener: () => void): () => void;
}

export function getCloudServices() {
  return globalThis.window?.cloudServices;
}
