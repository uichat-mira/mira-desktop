import fs from "node:fs";
import path from "node:path";
import type { BrowserRuntimeManagerOptions, BrowserRuntimeRecord, BrowserRuntimeStatus } from "./types.js";

const createWindowsSystemBrowserPaths = () => {
  const programFiles = process.env.PROGRAMFILES ?? "C:\\Program Files";
  const programFilesX86 =
    process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)";
  const localAppData =
    process.env.LOCALAPPDATA ??
    path.join(process.env.USERPROFILE ?? "C:\\Users\\Default", "AppData", "Local");

  return [
    {
      channel: "chrome" as const,
      executablePath: path.join(
        programFiles,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
      version: "system-detected",
    },
    {
      channel: "chrome" as const,
      executablePath: path.join(
        programFilesX86,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
      version: "system-detected",
    },
    {
      channel: "chrome" as const,
      executablePath: path.join(
        localAppData,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe",
      ),
      version: "system-detected",
    },
    {
      channel: "edge" as const,
      executablePath: path.join(
        programFiles,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      ),
      version: "system-detected",
    },
    {
      channel: "edge" as const,
      executablePath: path.join(
        programFilesX86,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      ),
      version: "system-detected",
    },
  ];
};

export const createDefaultSystemBrowserPaths = (
  platform: NodeJS.Platform = process.platform,
): NonNullable<BrowserRuntimeManagerOptions["systemBrowserPaths"]> => {
  if (platform === "darwin") {
    return [
      {
        channel: "chrome" as const,
        executablePath:
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        version: "system-detected",
      },
      {
        channel: "edge" as const,
        executablePath:
          "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        version: "system-detected",
      },
    ];
  }
  if (platform === "win32") {
    return createWindowsSystemBrowserPaths();
  }
  return [];
};

export class ComputerUseRuntimeManager {
  private readonly platform: NodeJS.Platform;
  private readonly now: () => Date;
  private readonly systemBrowserPaths: NonNullable<BrowserRuntimeManagerOptions["systemBrowserPaths"]>;

  constructor(options: BrowserRuntimeManagerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? (() => new Date());
    this.systemBrowserPaths = options.systemBrowserPaths ?? createDefaultSystemBrowserPaths(this.platform);
  }

  inspectSystemBrowsers(): BrowserRuntimeRecord[] {
    return this.systemBrowserPaths.filter(candidate => {
      try {
        if (!fs.statSync(candidate.executablePath).isFile()) return false;
        fs.accessSync(candidate.executablePath, this.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    }).map(candidate => ({
      source: "system",
      channel: candidate.channel,
      executablePath: candidate.executablePath,
      version: candidate.version ?? "system-detected",
      installedAt: this.now().toISOString(),
    }));
  }

  resolveRuntime(): BrowserRuntimeStatus {
    const inspectedCandidates = this.inspectSystemBrowsers();
    const runtime = inspectedCandidates[0];
    if (runtime) return { status: "ready", runtime, strategy: "system", inspectedCandidates };
    return {
      status: "not_installed",
      strategy: "unavailable",
      inspectedCandidates,
      reason: "No supported system browser (Chrome or Edge) was found. Playwright is unavailable; use the native Chujie browser when available.",
    };
  }
}
