import { useEffect, useState } from "react";
import { RefreshCw, SearchCode, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { getTerminalRuntime, type TerminalRuntime } from "@/shared/api/system";
import Badge from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import SectionCard, { SectionCardRow } from "@/shared/ui/SectionCard";

import gitLogo from "./assets/git.svg";
import nodejsLogo from "./assets/nodejs.svg";
import npmLogo from "./assets/npm.svg";
import uvLogo from "./assets/uv.svg";

const logos: Record<string, string> = {
  node: nodejsLogo,
  git: gitLogo,
  npm: npmLogo,
  npx: npmLogo,
  uv: uvLogo,
  uvx: uvLogo,
};
const names: Record<string, string> = {
  node: "Node.js",
  git: "Git",
  bash: "Bash",
  python: "Python",
};
const prefix = "settings.about.developmentEnvironment.";
const platforms: Record<string, string> = { win32: "Windows", darwin: "macOS" };

export default function DevelopmentEnvironmentSuiteCard() {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<TerminalRuntime | "failed" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getTerminalRuntime(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult(data);
      },
      () => {
        if (!controller.signal.aborted) setResult("failed");
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const data = result && result !== "failed" ? result : null;
  const refresh = t(prefix + (result === "failed" ? "retry" : "refresh"));

  return (
    <SectionCard
      title={t(prefix + "title")}
      meta={
        data && (
          <Badge variant="muted">
            {platforms[data.platform] ?? data.platform} · {data.architecture}
          </Badge>
        )
      }
      action={
        <Button
          variant="ghost"
          size="sm"
          disabled={!result}
          onClick={() => {
            setResult(null);
            setAttempt((value) => value + 1);
          }}
        >
          <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
          {refresh}
        </Button>
      }
    >
      {!data ? (
        <p
          role={result ? "alert" : "status"}
          className="px-4 py-4 text-sm text-text-secondary"
        >
          {t(prefix + (result ? "failure" : "loading"))}
        </p>
      ) : (
        <div role="list" className="divide-y divide-border">
          {data.components.map((tool) => {
            const logo = logos[tool.component];
            const Icon =
              tool.component === "shell" || tool.component === "bash"
                ? Terminal
                : SearchCode;
            const name =
              tool.component === "shell" || tool.component === "managedPython"
                ? t(prefix + tool.component)
                : (names[tool.component] ?? tool.component);
            const shell =
              tool.component === "shell" &&
              tool.executablePath?.split(/[\\/]/).pop();
            const available = tool.status === "available";
            return (
              <SectionCardRow key={tool.component} role="listitem">
                <div className="min-w-0">
                  <div
                    className="flex flex-wrap items-center gap-x-2 gap-y-1"
                    title={tool.executablePath}
                  >
                    {logo ? (
                      <img src={logo} alt="" className="h-4 w-4 shrink-0" />
                    ) : (
                      <Icon
                        aria-hidden="true"
                        className="h-4 w-4 shrink-0 text-text-secondary"
                      />
                    )}
                    <span className="text-sm font-medium text-text-primary">
                      {name}
                      {shell && " · " + shell}
                    </span>
                    {available && tool.version && (
                      <span className="font-mono text-xs text-text-secondary">
                        v{tool.version}
                      </span>
                    )}
                  </div>
                  {tool.bundleIssue && (
                    <p className="ml-6 mt-1 text-xs text-warning">
                      {t([
                        prefix + "issues." + tool.bundleIssue,
                        prefix + "issues.other",
                      ])}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1 text-xs text-text-secondary sm:flex-row sm:items-center sm:gap-4">
                  {tool.source !== "unavailable" && (
                    <span>{t(prefix + "sources." + tool.source)}</span>
                  )}
                  <span className="flex min-w-16 items-center justify-end gap-1.5">
                    <span
                      aria-hidden="true"
                      className={
                        "h-1.5 w-1.5 rounded-full " +
                        (available
                          ? "bg-success"
                          : tool.status === "not-installed"
                            ? "bg-text-secondary"
                            : "bg-warning")
                      }
                    />
                    {t(prefix + "states." + tool.status)}
                  </span>
                </div>
              </SectionCardRow>
            );
          })}
        </div>
      )}
    </SectionCard>
  );
}
