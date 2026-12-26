import { get } from "@/shared/lib/request";

export interface ServiceHealthData {
  service: string;
}

export interface GitCommitInfo {
  hash: string;
  shortHash: string;
  message: string;
  author: string;
  date: string;
}

export interface GitVersionInfo {
  version: string;
  commit: GitCommitInfo;
}

export interface GitInfo {
  branch: string;
  versions: GitVersionInfo[];
}

export interface AppMetaData {
  name: string;
  version: string;
  displayName: string;
  author: string;
  description: string;
  repositoryUrl: string;
  homepageUrl: string;
  links: Array<{
    label: string;
    value: string;
    href: string;
  }>;
  git?: GitInfo;
}

export interface DatabaseHealthData {
  ok: boolean;
  configured: boolean;
  mode: string;
  detail: string;
  vectorStore: {
    ok: boolean;
    provider: "sqlite-vec";
    detail: string;
    extensionPath?: string;
  };
}

export function getServiceHealth() {
  return get<ServiceHealthData>("/health");
}

export function getAppMeta() {
  return get<AppMetaData>("/app/meta");
}

export function getDatabaseHealth() {
  return get<DatabaseHealthData>("/db/health");
}

export interface TerminalTool {
  component: string;
  source: "bundled" | "project" | "system" | "uv" | "unavailable";
  status:
    | "available"
    | "unknown"
    | "unavailable"
    | "failed"
    | "timeout"
    | "not-installed";
  version?: string;
  executablePath?: string;
  bundleIssue?: string;
}

export interface TerminalRuntime {
  platform: string;
  architecture: string;
  manifestValid: boolean;
  components: TerminalTool[];
}

export async function getTerminalRuntime(signal?: AbortSignal) {
  const data = await get<TerminalRuntime>("/app/terminal-runtime", {
    signal,
    timeout: 20000,
  });
  if (
    !data?.platform ||
    !data.architecture ||
    !Array.isArray(data.components) ||
    !data.components.length ||
    data.components.some(
      (tool) => !tool?.component || !tool.source || !tool.status,
    )
  ) {
    throw new Error("Invalid terminal runtime response");
  }
  return data;
}
