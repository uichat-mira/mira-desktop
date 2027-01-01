import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTerminalDevRuntimeFacts,
  renderTerminalDevRuntimeFacts,
} from "../dev-runtime-facts.js";
import type { probeTerminalRuntime } from "../dev-runtime-probe.js";

type ProbeResult = Awaited<ReturnType<typeof probeTerminalRuntime>>;
type ProbeItem = ProbeResult["components"][number];

const item = (
  component: string,
  source: ProbeItem["source"],
  status: ProbeItem["status"],
  extra: Partial<ProbeItem> = {},
) => ({ component, source, status, ...extra }) as ProbeItem;

const runtime = (components: ProbeItem[]): ProbeResult => ({
  platform: process.platform,
  architecture: process.arch,
  manifestValid: true,
  components,
});

describe("Terminal Dev Runtime environment facts", () => {
  it("distinguishes verified, unverified, missing and uv-managed states", () => {
    const text = renderTerminalDevRuntimeFacts(
      runtime([
        item("node", "bundled", "available", {
          executablePath: "/private/runtime/node-runtime/node",
          version: "26.13.1",
        }),
        item("git", "system", "available", {
          executablePath: "/opt/homebrew/bin/git",
          version: "2.46.0",
        }),
        item("npm", "system", "unknown", {
          executablePath: "/opt/homebrew/bin/npm",
        }),
        item("jq", "system", "timeout"),
        item("python", "system", "unavailable"),
        item("ripgrep", "project", "unknown", {
          executablePath: "/workspace/node_modules/.bin/rg",
        }),
        item("managedPython", "uv", "available", {
          version: "3.12.8",
          executablePath: "/private/runtime/uv/python/3.12.8/bin/python3.12",
        }),
        item("shell", "system", "available", { version: "5.9" }),
      ]),
    );
    expect(text).toContain("- verified bundled: node 26.13.1");
    expect(text).toContain("- verified system (login shell may resolve differently): git 2.46.0");
    expect(text).toContain("- present, not verified: npm, jq (check timed out)");
    expect(text).toContain("- not on the Terminal PATH: python");
    expect(text).toContain("- workspace-local, not verified: rg");
    expect(text).toContain("- uv-managed Python: 3.12.8 installed for uv only, not on PATH");
    // No install path, host directory or credentials reach the model.
    for (const path of ["/private/", "/opt/", "/workspace/", ".bin"])
      expect(text).not.toContain(path);
    // The shell is already disclosed as the host shell; it is not duplicated.
    expect(text).not.toContain("shell 5.9");
  });

  it("reports an absent or failed managed Python without claiming PATH availability", () => {
    expect(
      renderTerminalDevRuntimeFacts(
        runtime([item("managedPython", "uv", "not-installed")]),
      ),
    ).toContain("- uv-managed Python: none installed");
    expect(
      renderTerminalDevRuntimeFacts(
        runtime([item("managedPython", "uv", "failed")]),
      ),
    ).toContain("- uv-managed Python: inventory check failed");
    const noUv = renderTerminalDevRuntimeFacts(
      runtime([item("managedPython", "uv", "unavailable")]),
    );
    expect(noUv).not.toContain("uv-managed Python");
  });

  it("shows the command that exists when python is satisfied by python3", () => {
    const text = renderTerminalDevRuntimeFacts(
      runtime([
        item("python", "system", "available", {
          executablePath: "/usr/local/bin/python3",
          version: "3.13.2",
        }),
      ]),
    );
    expect(text).toContain("- verified system (login shell may resolve differently): python3 3.13.2");
  });

  it("does not present an unverified state as available", () => {
    const text = renderTerminalDevRuntimeFacts(
      runtime([
        item("node", "system", "failed"),
        item("npm", "system", "unknown"),
        item("git", "system", "unavailable"),
      ]),
    );
    expect(text).not.toContain("- verified");
    expect(text).toContain("- present, not verified: node (check failed), npm");
    expect(text).toContain("- not on the Terminal PATH: git");
    expect(text).not.toContain("Run these through the terminal tool");
  });

  it("states that no expected command exists instead of inventing availability", () => {
    const text = renderTerminalDevRuntimeFacts(
      runtime([item("shell", "system", "available", { version: "5.9" })]),
    );
    expect(text).toBe(
      "Terminal development tools: none of the expected commands were found on the Terminal PATH.",
    );
  });

  it("stays bounded for the full component list", () => {
    const text = renderTerminalDevRuntimeFacts(
      runtime([
        ...["node", "npm", "npx", "git", "uv", "uvx", "ripgrep", "jq", "bash", "python"].map(
          (component) =>
            item(component, "bundled", "available", {
              executablePath: "/private/runtime/bin/" + component,
              version: "99.99.99",
            }),
        ),
        item("managedPython", "uv", "available", { version: "3.13.9" }),
      ]),
    );
    expect(text.split("\n")).toHaveLength(4);
    expect(text.length).toBeLessThan(700);
  });
});

describe("Terminal Dev Runtime fact reuse", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const synthetic = (version: string) =>
    runtime([item("node", "system", "available", { version })]) as ProbeResult;

  it("probes once per environment and re-probes only after the key changes", async () => {
    const probe = vi.fn(async () => synthetic("22.0.0"));
    const facts = createTerminalDevRuntimeFacts(probe as unknown as typeof probeTerminalRuntime);
    vi.stubEnv("PATH", "/one");
    const input = { workspaceRoot: "/workspace-a", shell: "/bin/zsh" };

    const [first, second] = await Promise.all([
      facts.environmentFacts(input),
      facts.environmentFacts(input),
    ]);
    expect(first).toBe(second);
    await facts.environmentFacts(input);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(facts.probeCount()).toBe(1);

    vi.stubEnv("PATH", "/two");
    await facts.environmentFacts(input);
    expect(probe).toHaveBeenCalledTimes(2);

    // A different governed workspace is a different authorization environment.
    await facts.environmentFacts({ workspaceRoot: "/workspace-b", shell: "/bin/zsh" });
    expect(probe).toHaveBeenCalledTimes(3);
    expect(facts.probeCount()).toBe(3);
  });

  it("does not reuse one environment's result for another", async () => {
    const probe = vi.fn(async (_shell: string, workspaceRoot?: string | null) =>
      synthetic(workspaceRoot === "/a" ? "22.0.0" : "23.0.0"),
    );
    const facts = createTerminalDevRuntimeFacts(probe as unknown as typeof probeTerminalRuntime);
    expect(await facts.environmentFacts({ workspaceRoot: "/a", shell: "/bin/zsh" })).toContain(
      "node 22.0.0",
    );
    expect(await facts.environmentFacts({ workspaceRoot: "/b", shell: "/bin/zsh" })).toContain(
      "node 23.0.0",
    );
  });

  it("passes the governed workspace root to the existing probe", async () => {
    const probe = vi.fn(async () => synthetic("22.0.0"));
    const facts = createTerminalDevRuntimeFacts(probe as unknown as typeof probeTerminalRuntime);
    await facts.environmentFacts({ workspaceRoot: "/workspace", shell: "/bin/bash" });
    expect(probe.mock.calls[0]).toEqual(["/bin/bash", "/workspace"]);
  });
});
