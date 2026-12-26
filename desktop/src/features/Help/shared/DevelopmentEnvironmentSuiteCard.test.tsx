// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTerminalRuntime, type TerminalRuntime } from "@/shared/api/system";
import DevelopmentEnvironmentSuiteCard from "./DevelopmentEnvironmentSuiteCard";

vi.mock("@/shared/api/system", () => ({ getTerminalRuntime: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string | string[]) => (Array.isArray(key) ? key[0] : key),
  }),
}));
const api = vi.mocked(getTerminalRuntime);
const prefix = "settings.about.developmentEnvironment.";
afterEach(() => {
  cleanup();
  api.mockReset();
});

describe("DevelopmentEnvironmentSuiteCard", () => {
  it.each([
    ["win32", "x64", "Windows", "bundled"],
    ["darwin", "arm64", "macOS", "system"],
    ["darwin", "x64", "macOS", "system"],
  ] as const)(
    "uses %s %s probe results",
    async (platform, architecture, label, source) => {
      api.mockResolvedValueOnce({
        platform,
        architecture,
        manifestValid: true,
        components: [
          {
            component: "git",
            status: "available",
            source: "bundled",
            version: "9.8.7",
          },
          { component: "bash", status: "available", source, version: "6.0" },
          {
            component: "shell",
            status: "available",
            source: "system",
            executablePath:
              platform === "win32" ? "C:\\Windows\\pwsh.exe" : "/bin/zsh",
            version: "7.1",
          },
          { component: "python", status: "unknown", source: "project" },
        ],
      });
      render(<DevelopmentEnvironmentSuiteCard />);
      expect(screen.getByRole("status")).toHaveTextContent(prefix + "loading");
      expect(
        await screen.findByText(label + " · " + architecture),
      ).toBeVisible();
      expect(screen.getByText("v9.8.7")).toBeVisible();
      expect(
        screen.getByText("Bash").closest('[role="listitem"]'),
      ).toHaveTextContent(prefix + "sources." + source);
      expect(screen.getByText(prefix + "sources.project")).toBeVisible();
      expect(screen.getByText(prefix + "states.unknown")).toBeVisible();
      expect(screen.getAllByRole("listitem")).toHaveLength(4);
      expect(
        screen.getByText(
          prefix + "shell · " + (platform === "win32" ? "pwsh.exe" : "zsh"),
        ),
      ).toBeVisible();
      expect(api).toHaveBeenCalledTimes(1);
    },
  );

  it("retains the reason for system takeover and distinguishes failed, missing and on-demand tools", async () => {
    api.mockResolvedValueOnce({
      platform: "darwin",
      architecture: "x64",
      manifestValid: false,
      components: [
        {
          component: "git",
          source: "system",
          status: "available",
          version: "4.2",
          bundleIssue: "checksum",
        },
        {
          component: "jq",
          source: "unavailable",
          status: "unavailable",
          bundleIssue: "missing",
        },
        {
          component: "uv",
          source: "bundled",
          status: "timeout",
          version: "stale",
        },
        { component: "npx", source: "bundled", status: "failed" },
        { component: "managedPython", source: "uv", status: "not-installed" },
      ],
    });
    render(<DevelopmentEnvironmentSuiteCard />);
    expect(await screen.findByText("v4.2")).toBeVisible();
    for (const key of [
      "issues.checksum",
      "issues.missing",
      "states.timeout",
      "states.failed",
      "states.unavailable",
      "states.not-installed",
      "sources.system",
    ]) {
      expect(screen.getByText(prefix + key)).toBeVisible();
    }
    expect(screen.queryByText("vstale")).toBeNull();
  });

  it("clears stale data during refresh, shows failure and retries", async () => {
    const data: TerminalRuntime = {
      platform: "darwin",
      architecture: "arm64",
      manifestValid: true,
      components: [
        {
          component: "node",
          source: "bundled",
          status: "available",
          version: "7.1",
        },
      ],
    };
    api
      .mockResolvedValueOnce(data)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(data);
    render(<DevelopmentEnvironmentSuiteCard />);
    await screen.findByText("v7.1");
    fireEvent.click(screen.getByRole("button"));
    expect(screen.queryByText("v7.1")).toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      prefix + "failure",
    );
    expect(screen.queryByText(/macOS/)).toBeNull();
    fireEvent.click(screen.getByRole("button"));
    expect(await screen.findByText("v7.1")).toBeVisible();
  });
});
