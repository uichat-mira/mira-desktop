export type BrowserRuntimeRecord = {
  source: "system";
  channel: "chrome" | "edge";
  executablePath: string;
  version: string;
  installedAt: string;
};

export type BrowserRuntimeStatus =
  | { status: "ready"; runtime: BrowserRuntimeRecord; strategy: "system"; inspectedCandidates: BrowserRuntimeRecord[] }
  | { status: "not_installed"; strategy: "unavailable"; inspectedCandidates: BrowserRuntimeRecord[]; reason: string };

export type BrowserRuntimeManagerOptions = {
  platform?: NodeJS.Platform;
  now?: () => Date;
  systemBrowserPaths?: Array<{
    channel: "chrome" | "edge";
    executablePath: string;
    version?: string;
  }>;
};
