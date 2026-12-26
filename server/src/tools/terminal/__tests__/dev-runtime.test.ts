import fs from "node:fs";
import { probeTerminalRuntime } from "../dev-runtime-probe.js";
import path from "node:path";
import crypto from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  inspectTerminalDevRuntime,
  resolveTerminalRuntimeExecutable,
  resolveTerminalDevRuntimeEnvironment,
} from "../dev-runtime.js";

const tempRoots: string[] = [];

const makeTempRoot = () => {
  const base = path.resolve(
    import.meta.dirname,
    "../../../../../.test-artifact",
  );
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "mira-terminal-dev-runtime-"));
  tempRoots.push(root);
  return root;
};

const writeExecutable = (root: string, relativePath: string) => {
  const destination = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, "test", { mode: 0o755 });
};

const systemExecutableName = (command: string) =>
  process.platform === "win32" ? `${command}.exe` : command;

const writeManifest = (resourcesRoot: string) => {
  const win = process.platform === "win32";
  const exe = win ? ".exe" : "";
  const components = {
    node: "node-runtime/node" + exe,
    npm: "node-runtime/npm" + (win ? ".cmd" : ""),
    npx: "node-runtime/npx" + (win ? ".cmd" : ""),
    git: win
      ? "terminal-runtime/git/cmd/git.exe"
      : "terminal-runtime/git/bin/git",
    uv: "terminal-runtime/bin/uv" + exe,
    uvx: "terminal-runtime/bin/uvx" + exe,
    jq: "terminal-runtime/bin/jq" + exe,
    ripgrep: "terminal-runtime/bin/rg" + exe,
    ...(win && { bash: "terminal-runtime/git/usr/bin/bash.exe" }),
  };
  const hash = crypto.createHash("sha256").update("test").digest("hex");
  const files = Object.fromEntries(
    ["msys-2.0.dll", "msys-bz2-1.dll"].map((name) => {
      const file = "terminal-runtime/git/usr/bin/" + name;
      writeExecutable(resourcesRoot, file);
      return [file, hash];
    }),
  );
  writeExecutable(resourcesRoot, "terminal-runtime/git/libexec/git-core/git");
  for (const relativePath of Object.values(components)) {
    writeExecutable(resourcesRoot, relativePath);
  }
  const manifestPath = path.join(
    resourcesRoot,
    "terminal-runtime",
    "manifest.json",
  );
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 1,
      platform: win ? "windows" : process.platform,
      architecture: process.arch,
      components: Object.fromEntries(
        Object.entries(components).map(([component, runtimePath]) => [
          component,
          {
            component,
            version: "test",
            files,
            binarySha256: hash,
            runtimePath,
            architecture: process.arch,
            runtimeSha256: crypto
              .createHash("sha256")
              .update(fs.readFileSync(path.join(resourcesRoot, runtimePath)))
              .digest("hex"),
          },
        ]),
      ),
      pathOrder: [
        "node-runtime",
        "terminal-runtime/bin",
        ...(win
          ? [
              "terminal-runtime/git/cmd",
              "terminal-runtime/git/mingw64/bin",
              "terminal-runtime/git/usr/bin",
            ]
          : ["terminal-runtime/git/bin"]),
        "system",
      ],
    }),
  );
};

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("Terminal Dev Runtime resolution", () => {
  it("prefers every verified bundled component before the system PATH", () => {
    const resourcesRoot = makeTempRoot();
    writeManifest(resourcesRoot);
    const resolution = inspectTerminalDevRuntime({
      resourcesRoot,
      systemPath: "C:\\Windows\\System32",
    });

    expect(resolution.manifestValid).toBe(true);
    expect(resolution.components.node.source).toBe("bundled");
    expect(resolution.components.git.source).toBe("bundled");
    expect(resolution.components.ripgrep.source).toBe("bundled");
    expect(resolution.pathEntries[0]).toBe(
      path.join(resourcesRoot, "node-runtime"),
    );
  });

  it("preserves system PATH and reports unavailable components without a manifest", () => {
    const resourcesRoot = makeTempRoot();
    const systemRoot = makeTempRoot();
    writeExecutable(systemRoot, systemExecutableName("git"));
    const resolution = inspectTerminalDevRuntime({
      resourcesRoot,
      systemPath: systemRoot,
    });

    expect(resolution.manifestValid).toBe(false);
    expect(resolution.components.git.source).toBe("system");
    expect(resolution.components.uv.source).toBe("unavailable");
  });

  it("prefixes bundled directories even when a command supplies a PATH override", () => {
    const resourcesRoot = makeTempRoot();
    writeManifest(resourcesRoot);
    const resolved = resolveTerminalDevRuntimeEnvironment({
      UI_CHAT_DESKTOP_RESOURCES_ROOT: resourcesRoot,
      PATH: "C:\\custom-system-bin",
    });

    expect(resolved.PATH.split(path.delimiter)[0]).toBe(
      path.join(resourcesRoot, "node-runtime"),
    );
    expect(resolved.PATH).toContain("C:\\custom-system-bin");
    expect(JSON.parse(resolved.UI_CHAT_TERMINAL_RUNTIME_COMPONENTS).uv).toBe(
      "bundled",
    );
  });

  it("reserves project rg for the shell and keeps internal searches on trusted tools", () => {
    const root = makeTempRoot();
    const project = makeTempRoot();
    const system = makeTempRoot();
    const rg = systemExecutableName("rg");
    writeManifest(root);
    writeExecutable(project, rg);
    writeExecutable(system, rg);
    const env = {
      UI_CHAT_DESKTOP_RESOURCES_ROOT: root,
      UI_CHAT_WORKSPACE_ROOT: project,
      PATH: [project, system].join(path.delimiter),
    };
    expect(inspectTerminalDevRuntime({ env }).components.ripgrep.source).toBe("project");
    const bundled = path.join(root, "terminal-runtime/bin", rg);
    expect(resolveTerminalRuntimeExecutable("ripgrep", env).executablePath).toBe(bundled);
    fs.unlinkSync(bundled);
    expect(resolveTerminalRuntimeExecutable("ripgrep", env).executablePath).toBe(path.join(system, rg));
    fs.unlinkSync(path.join(system, rg));
    expect(resolveTerminalRuntimeExecutable("ripgrep", env).source).toBe("unavailable");
  });

  it("rejects a corrupted bundled executable and reports the system fallback", () => {
    const resourcesRoot = makeTempRoot();
    const systemRoot = makeTempRoot();
    writeManifest(resourcesRoot);
    writeExecutable(systemRoot, systemExecutableName("rg"));
    const manifestPath = path.join(
      resourcesRoot,
      "terminal-runtime",
      "manifest.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.components.ripgrep.runtimeSha256 = "0".repeat(64);
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    const resolution = inspectTerminalDevRuntime({
      resourcesRoot,
      systemPath: systemRoot,
    });
    const resolvedEnv = resolveTerminalDevRuntimeEnvironment({
      UI_CHAT_DESKTOP_RESOURCES_ROOT: resourcesRoot,
      PATH: systemRoot,
    });

    expect(resolution.components.ripgrep.source).toBe("system");
    expect(resolution.components.ripgrep.executablePath).toBe(
      path.join(systemRoot, systemExecutableName("rg")),
    );
    expect(resolvedEnv.PATH).not.toContain(
      path.join(resourcesRoot, "terminal-runtime", "bin"),
    );
  });
});

describe("Terminal environment diagnostics", () => {
  it("rejects a foreign architecture and untrusted search paths", () => {
    const root = makeTempRoot();
    writeManifest(root);
    const file = path.join(root, "terminal-runtime/manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    const inspect = () =>
      inspectTerminalDevRuntime({ resourcesRoot: root, systemPath: "" });
    manifest.architecture = process.arch === "arm64" ? "x64" : "arm64";
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(inspect().components.node.bundleIssue).toBe("wrong-target");
    manifest.architecture = process.arch;
    manifest.pathOrder.unshift("../foreign");
    fs.writeFileSync(file, JSON.stringify(manifest));
    expect(inspect().pathEntries).toEqual([]);
  });

  it("keeps an active project ahead of bundled tools without running its scripts", async () => {
    const root = makeTempRoot();
    const project = makeTempRoot();
    const original = process.env.PATH;
    writeManifest(root);
    const virtual = path.join(project, ".venv");
    const dir = path.join(
      virtual,
      process.platform === "win32" ? "Scripts" : "bin",
    );
    writeExecutable(dir, systemExecutableName("python"));
    writeExecutable(project, systemExecutableName("node"));
    const env = {
      VIRTUAL_ENV: virtual,
      PATH: project,
      UI_CHAT_DESKTOP_RESOURCES_ROOT: root,
    };
    const resolved = resolveTerminalDevRuntimeEnvironment(env, project);
    expect(resolved.PATH.split(path.delimiter).slice(0, 2)).toEqual([
      dir,
      project,
    ]);
    const result = await probeTerminalRuntime("absent", project, {
      VIRTUAL_ENV: virtual,
      PATH: project,
    });
    for (const name of ["node", "python"]) {
      expect(result.components.find((c) => c.component === name)).toMatchObject(
        { source: "project", status: "unknown" },
      );
    }
    expect(process.env.PATH).toBe(original);
  });

  it.runIf(process.platform === "darwin")("does not run Apple developer shims through PATH aliases", async () => {
    const bin = makeTempRoot();
    fs.symlinkSync("/usr/bin/git", path.join(bin, "git"));
    fs.symlinkSync("/usr/bin/python3", path.join(bin, "python3"));
    const result = await probeTerminalRuntime("absent", null, { PATH: bin });
    for (const name of ["git", "python"]) {
      expect(result.components.find((c) => c.component === name)).toMatchObject({
        source: "system", status: "unknown",
      });
    }
  });

  it("reports missing siblings and excludes the whole shared directory", () => {
    const root = makeTempRoot();
    writeManifest(root);
    fs.unlinkSync(
      path.join(root, "terminal-runtime/bin", systemExecutableName("jq")),
    );
    const { components } = inspectTerminalDevRuntime({
      resourcesRoot: root,
      systemPath: "",
    });
    expect(components.jq.bundleIssue).toBe("missing");
    expect(components.uv.bundleIssue).toBe("group-disabled");
    expect(components.uv.source).toBe("unavailable");
  });

  it.skipIf(process.platform === "win32").each(["timeout", "invalid"])(
    "classifies %s probes independently of unrelated tool startup",
    async (scenario) => {
      const root = makeTempRoot();
      writeManifest(root);
      const file = path.join(root, "terminal-runtime/manifest.json");
      const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
      const scripts: Record<string, string> = scenario === "timeout"
        ? { jq: "exec /bin/sleep 5" }
        : {
            ripgrep: "echo unknown",
            uv: 'if [ "$1" = --version ]; then echo uv 1.2.3; else exit 1; fi',
          };
      for (const [key, script] of Object.entries(scripts)) {
        const entry = manifest.components[key];
        const content = "#!/bin/sh\n" + script + "\n";
        fs.writeFileSync(path.join(root, entry.runtimePath), content);
        entry.runtimeSha256 = crypto
          .createHash("sha256")
          .update(content)
          .digest("hex");
      }
      fs.writeFileSync(file, JSON.stringify(manifest));
      const result = await probeTerminalRuntime(
        "absent",
        null,
        { PATH: "", UI_CHAT_DESKTOP_RESOURCES_ROOT: root },
        scenario === "timeout" ? 300 : undefined,
      );
      const statuses = Object.fromEntries(
        result.components.map((c) => [c.component, c.status]),
      );
      if (scenario === "timeout") expect(statuses.jq).toBe("timeout");
      else expect(statuses).toMatchObject({ ripgrep: "unknown", managedPython: "failed" });
    },
    12_000,
  );
});

it.skipIf(process.platform === "win32")("reasserts the private PATH after login initialization only for the child", async () => {
  const { execFileSync } = await import("node:child_process");
  const { initializePosixPath } = await import("../dev-runtime.js");
  const root = makeTempRoot();
  writeManifest(root);
  const env = resolveTerminalDevRuntimeEnvironment({
    PATH: "/usr/bin:/bin",
    UI_CHAT_DESKTOP_RESOURCES_ROOT: root,
  });
  const before = process.env.PATH;
  const actual = execFileSync("/bin/sh", ["-c", "PATH=/usr/bin:/bin; " + initializePosixPath("command -v git")], { env, encoding: "utf8" });
  expect(actual.trim()).toBe(path.join(root, "terminal-runtime/git/bin/git"));
  expect(process.env.PATH).toBe(before);
});
