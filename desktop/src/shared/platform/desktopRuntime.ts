export type DesktopHostKind = "browser" | "electron";

export interface DesktopRuntimeInfo {
  hostKind: DesktopHostKind;
  platform: string;
  isPackaged: boolean;
  backendUrl: string;
}

const browserRuntime: DesktopRuntimeInfo = {
  hostKind: "browser",
  platform: "browser",
  isPackaged: false,
  backendUrl: "",
};

const isDesktopRuntimeInfo = (
  value: unknown,
): value is DesktopRuntimeInfo => {
  if (!value || typeof value !== "object") {
    return false;
  }

  const runtime = value as Partial<DesktopRuntimeInfo>;

  return (
    (runtime.hostKind === "browser" ||
      runtime.hostKind === "electron") &&
    typeof runtime.platform === "string" &&
    typeof runtime.isPackaged === "boolean" &&
    typeof runtime.backendUrl === "string"
  );
};

export function getDesktopRuntime(): DesktopRuntimeInfo {
  const injectedRuntime = globalThis.window?.desktopRuntime;

  if (isDesktopRuntimeInfo(injectedRuntime)) {
    return injectedRuntime;
  }

  return browserRuntime;
}

export function isDesktopShell(runtime = getDesktopRuntime()) {
  return runtime.hostKind !== "browser";
}

export function getApiBaseUrl() {
  const viteApiUrl = import.meta.env.VITE_API_URL;
  if (viteApiUrl) {
    return viteApiUrl;
  }

  const runtime = getDesktopRuntime();

  return isDesktopShell(runtime) ? runtime.backendUrl : "/api";
}

export function getChatApiUrl() {
  const runtime = getDesktopRuntime();

  return isDesktopShell(runtime)
    ? `${runtime.backendUrl}/proxy/chat/default`
    : "/api/proxy/chat/default";
}

export function getRuntimeDisplayLabel(runtime = getDesktopRuntime()) {
  if (runtime.hostKind === "electron") {
    return `Electron · ${runtime.platform}`;
  }

  return "Browser Preview";
}

export function getRuntimeDescription(runtime = getDesktopRuntime()) {
  if (runtime.hostKind === "electron") {
    return "Electron 运行时通过后端 API 检查状态。";
  }

  return "当前为浏览器预览模式，状态检查通过 /api 代理访问后端。";
}

export type ScheduleTarget = { planId: string; occurrenceId: string };

export type ScheduleOpen = ScheduleTarget | { view: "recent" };

export function onScheduleOpen(listener: (target: ScheduleOpen) => void) {
  if (!isDesktopShell()) return;
  return globalThis.window?.desktopSchedule?.onOpen(listener);
}

export async function syncScheduleSession(token: string | null): Promise<void> {
  if (!isDesktopShell()) return;
  const sync = globalThis.window?.desktopShell?.syncScheduleSession;
  if (!sync) throw new Error("Schedule session bridge unavailable");
  await sync(token);
}

export async function openExternalUrl(url: string) {
  const trimmedUrl = url.trim();
  const runtime = getDesktopRuntime();

  if (/[\r\n]/.test(trimmedUrl)) {
    throw new Error("仅支持打开 http(s) 或 mailto 外部链接");
  }

  let protocol = "";
  try {
    protocol = new URL(trimmedUrl).protocol.toLowerCase();
  } catch {
    throw new Error("仅支持打开 http(s) 或 mailto 外部链接");
  }

  if (protocol !== "http:" && protocol !== "https:" && protocol !== "mailto:") {
    throw new Error("仅支持打开 http(s) 或 mailto 外部链接");
  }

  if (runtime.hostKind === "electron") {
    const desktopShell = globalThis.window?.desktopShell;
    if (!desktopShell) {
      throw new Error("Electron native bridge 不可用，无法打开外部链接");
    }

    await desktopShell.openExternal(trimmedUrl);
    return;
  }

  globalThis.window?.open(trimmedUrl, "_blank", "noopener,noreferrer");
}
