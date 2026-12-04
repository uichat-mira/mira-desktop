import { getDesktopRuntime } from "./desktopRuntime";

export interface DesktopBrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DesktopBrowserState {
  url: string | null;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  crashed: boolean;
  error?: {
    code: number | string;
    description: string;
  };
}

export interface DesktopBrowserReservation {
  lease: string;
  profileId: "default";
  state: DesktopBrowserState;
}

export interface DesktopBrowserBridge {
  acquire(): Promise<DesktopBrowserReservation>;
  release(lease: string): Promise<boolean>;
  navigate(lease: string, url: string): Promise<boolean>;
  goBack(lease: string): Promise<boolean>;
  goForward(lease: string): Promise<boolean>;
  reload(lease: string): Promise<boolean>;
  stop(lease: string): Promise<boolean>;
  present(lease: string, bounds: DesktopBrowserBounds): Promise<boolean>;
  hide(lease: string): Promise<boolean>;
  getState(lease: string): Promise<DesktopBrowserState>;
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
  if (!bridge) {
    throw new Error("Electron Browser native bridge 不可用");
  }

  return bridge;
};

export function isDesktopBrowserAvailable() {
  return (
    getDesktopRuntime().hostKind === "electron" &&
    Boolean(globalThis.window?.desktopBrowser)
  );
}

export function acquireDesktopBrowser(): Promise<DesktopBrowserReservation> {
  return getDesktopBrowserBridge().acquire();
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

export function onDesktopBrowserOpenRequested(
  lease: string,
  listener: (url: string) => void,
) {
  return getDesktopBrowserBridge().onOpenRequested(lease, listener);
}
