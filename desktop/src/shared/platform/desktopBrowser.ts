import { getDesktopRuntime } from "./desktopRuntime";
import { getSession } from "../lib/sessionStorage";

export interface DesktopBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserControl = "ai" | "human" | "handoff";
export interface DesktopBrowserState {
  control?: BrowserControl;
  controlRevision?: number;
  url: string | null;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  crashed: boolean;
  error?: {
    code: number | string;
    description: string;
    // Main-validated HTTP(S) target of a failed navigation, if known.
    url?: string;
  };
}

export interface DesktopBrowserReservation {
  lease: string;
  profileId: "default";
  state: DesktopBrowserState;
}

export type DesktopBrowserObservationRequest = { threadId: string; profileId: string; createTab?: boolean; expiresAt?: number };
export type DesktopBrowserObservationTargets = {
  activeTabId: string | null;
  createdTabId?: string;
  openable?: boolean;
  tabs: Array<{ id: string; title: string; url: string | null; status: "live" | "checkpoint" | "unavailable"; lease: string | null }>;
};

export type BrowserProxy = { mode: "system" | "direct" } | { mode: "http" | "socks5"; host: string; port: number };
export type BrowserSettings = { proxy: BrowserProxy; hasLiveTabs: boolean };

export type BrowserPlugin = {
  id: string; name: string; version: number; selector: string; script: string;
  permissions: ("read" | "panel" | "storage")[]; sites: string[];
};
export type PluginReview = { pkg: BrowserPlugin; source: "builtin" | "user" | "assistant"; digest: string };
export type InstalledPlugin = BrowserPlugin & {
  source: PluginReview["source"]; grants: string[]; enabled: boolean; previousVersion?: number;
  applicable: boolean; running: boolean; error?: string;
};
export type PluginList = {
  problem?: string;
  plugins: InstalledPlugin[];
  proposal?: PluginReview & { matched: number; output: number; from: number | null };
};
export type PluginCommand =
  | { action: "dismiss"; id: string; digest: string }
  | { action: "install" | "update"; id: string; pkg: BrowserPlugin; source: PluginReview["source"]; approvedDigest: string }
  | { action: "grant" | "revoke"; id: string; site: string }
  | { action: "open" | "enable" | "disable" | "rollback" | "uninstall"; id: string };
type PluginRequest = { kind: "list" } | { kind: "preview"; pkg?: unknown; builtin?: boolean } |
  { kind: "change"; command: PluginCommand };

export function requestBrowserPlugins(lease: string, site: string, request: Extract<PluginRequest, { kind: "preview" }>): Promise<PluginReview>;
export function requestBrowserPlugins(lease: string, site: string, request: Exclude<PluginRequest, { kind: "preview" }>): Promise<PluginList>;
export function requestBrowserPlugins(lease: string, site: string, request: PluginRequest) {
  const bridge = getDesktopBrowserBridge();
  if (!bridge.plugins) return Promise.reject(new Error("PLUGIN_UNAVAILABLE"));
  return bridge.plugins(lease, site, request);
}

export interface DesktopBrowserBridge {
  plugins?(lease: string, site: string, request: PluginRequest): Promise<PluginList | PluginReview>;
  onObservationQuery?(listener: (request: DesktopBrowserObservationRequest) => DesktopBrowserObservationTargets | null): () => void;
  acquire(token: string): Promise<DesktopBrowserReservation>;
  revoke(): Promise<void>;
  clearProfile(lease: string): Promise<boolean>;
  readSettings(token: string): Promise<BrowserSettings>;
  updateProxy(token: string, proxy: BrowserProxy): Promise<BrowserSettings>;
  clearAccountProfile(token: string): Promise<"cleared" | "cancelled" | "failed">;
  clearAccountCache(token: string): Promise<void>;
  release(lease: string): Promise<boolean>;
  navigate(lease: string, url: string): Promise<boolean>;
  goBack(lease: string): Promise<boolean>;
  goForward(lease: string): Promise<boolean>;
  reload(lease: string): Promise<boolean>;
  stop(lease: string): Promise<boolean>;
  present(lease: string, bounds: DesktopBrowserBounds): Promise<boolean>;
  hide(lease: string): Promise<boolean>;
  getState(lease: string): Promise<DesktopBrowserState>;
  setControl(lease:string,next:"ai"|"human"):Promise<boolean>;
  subscribe(
    lease: string,
    listener: (state: DesktopBrowserState) => void,
  ): () => void;
  onOpenRequested(
    lease: string,
    listener: (url: string) => void,
  ): () => void;
}

const getDesktopBrowserBridge = (): DesktopBrowserBridge => {
  if (getDesktopRuntime().hostKind !== "electron") {
    throw new Error("Mira 内置浏览器仅支持 Electron 桌面端");
  }

  const bridge = globalThis.window?.desktopBrowser;
  if (!bridge || typeof bridge.revoke !== "function" || typeof bridge.clearProfile !== "function") {
    throw new Error("Electron Browser native bridge 不可用");
  }

  return bridge;
};

export function isDesktopBrowserAvailable() {
  return (
    getDesktopRuntime().hostKind === "electron" &&
    typeof globalThis.window?.desktopBrowser?.revoke === "function" &&
    typeof globalThis.window?.desktopBrowser?.clearProfile === "function"
  );
}

function localBrowserToken() {
  const token = getSession()?.token;
  if (!token) throw new Error("Mira 本地登录状态不可用");
  return token;
}

export function readDesktopBrowserSettings() {
  return getDesktopBrowserBridge().readSettings(localBrowserToken());
}
export function updateDesktopBrowserProxy(proxy: BrowserProxy) {
  return getDesktopBrowserBridge().updateProxy(localBrowserToken(), proxy);
}
export function clearDesktopBrowserAccountProfile() {
  return getDesktopBrowserBridge().clearAccountProfile(localBrowserToken());
}
export function clearDesktopBrowserAccountCache() {
  return getDesktopBrowserBridge().clearAccountCache(localBrowserToken());
}

export function acquireDesktopBrowser(): Promise<DesktopBrowserReservation> {
  const bridge = getDesktopBrowserBridge();
  const token = getSession()?.token;
  if (!token) throw new Error("Mira 本地登录状态不可用");
  return bridge.acquire(token);
}

export async function revokeDesktopBrowserScope(): Promise<void> {
  if (!isDesktopBrowserAvailable()) return Promise.resolve();
  return getDesktopBrowserBridge().revoke();
}

export function clearDesktopBrowserProfile(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().clearProfile(lease);
}

export function releaseDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().release(lease);
}

export function navigateDesktopBrowser(
  lease: string,
  url: string,
): Promise<boolean> {
  return getDesktopBrowserBridge().navigate(lease, url);
}

export function goBackDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().goBack(lease);
}

export function goForwardDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().goForward(lease);
}

export function reloadDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().reload(lease);
}

export function stopDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().stop(lease);
}

export function presentDesktopBrowser(
  lease: string,
  bounds: DesktopBrowserBounds,
): Promise<boolean> {
  return getDesktopBrowserBridge().present(lease, bounds);
}

export function hideDesktopBrowser(lease: string): Promise<boolean> {
  return getDesktopBrowserBridge().hide(lease);
}

export function setDesktopBrowserControl(lease:string,next:"ai"|"human"):Promise<boolean> {
  return getDesktopBrowserBridge().setControl(lease,next);
}

export function getDesktopBrowserState(
  lease: string,
): Promise<DesktopBrowserState> {
  return getDesktopBrowserBridge().getState(lease);
}

export function subscribeDesktopBrowser(
  lease: string,
  listener: (state: DesktopBrowserState) => void,
) {
  return getDesktopBrowserBridge().subscribe(lease, listener);
}

export function onDesktopBrowserObservationQuery(
  listener: (request: DesktopBrowserObservationRequest) => DesktopBrowserObservationTargets | null,
) {
  if (!isDesktopBrowserAvailable()) return () => {};
  return getDesktopBrowserBridge().onObservationQuery?.(listener) ?? (() => {});
}

export function onDesktopBrowserOpenRequested(
  lease: string,
  listener: (url: string) => void,
) {
  return getDesktopBrowserBridge().onOpenRequested(lease, listener);
}
