import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  findCommand,
  inspectTerminalDevRuntime,
  type TerminalDevRuntimeComponentStatus,
} from "./dev-runtime.js";

const execute = promisify(execFile);
type Item = Omit<TerminalDevRuntimeComponentStatus, "component" | "source"> & {
  component: string;
  source: TerminalDevRuntimeComponentStatus["source"] | "uv";
};
type Result = Item & {
  status:
    | "available"
    | "unknown"
    | "unavailable"
    | "failed"
    | "timeout"
    | "not-installed";
};

export async function probeTerminalRuntime(
  shell: string,
  workspaceRoot?: string | null,
  env: NodeJS.ProcessEnv = process.env,
  timeout = 5000,
) {
  const runtime = inspectTerminalDevRuntime({ env, workspaceRoot });
  const dirs = runtime.searchPath.split(path.delimiter);
  const shellPath = findCommand(shell, dirs);
  const items: Item[] = [
    ...Object.values(runtime.components),
    {
      component: "shell",
      source: shellPath ? "system" : "unavailable",
      executablePath: shellPath,
    },
  ];
  const cwd = process.platform === "win32" ? env.SystemRoot : "/";
  const safe = (file: string) => {
    const real = fs.realpathSync(file);
    return (
      ![
        workspaceRoot,
        env.UI_CHAT_WORKSPACE_ROOT,
        env.VIRTUAL_ENV,
        env.CONDA_PREFIX,
      ].some(
        (root) =>
          root &&
          [file, real].some((candidate) => {
            const relative = path.relative(root, candidate);
            return !relative.startsWith("..") && !path.isAbsolute(relative);
          }),
      ) && !/[\\/]node_modules[\\/]\.bin[\\/]/i.test(file)
    );
  };
  const run = async (file: string, args: string[]) => {
    const { stdout } = await execute(file, args, {
      cwd,
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: 128 * 1024,
      windowsHide: true,
      env: {
        PATH: [
          ...runtime.pathEntries,
          process.platform === "win32"
            ? path.join(env.SystemRoot ?? "", "System32")
            : "/usr/bin:/bin",
        ].join(path.delimiter),
        HOME: env.HOME,
        USERPROFILE: env.USERPROFILE,
        APPDATA: env.APPDATA,
        LOCALAPPDATA: env.LOCALAPPDATA,
        SystemRoot: env.SystemRoot,
        TEMP: env.TEMP,
        TMP: env.TMP,
        UV_PYTHON_INSTALL_DIR: env.UV_PYTHON_INSTALL_DIR,
        UV_OFFLINE: "1",
        UV_PYTHON_DOWNLOADS: "never",
        npm_config_offline: "true",
        npm_config_update_notifier: "false",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    return stdout.trim();
  };
  const probe = async (item: Item): Promise<Result> => {
    const file = item.executablePath;
    if (!file) return { ...item, status: "unavailable" };
    try {
      if (item.source === "project" || !safe(file))
        return { ...item, source: "project", status: "unknown" };
      const name = item.component;
      // Never run user-provided script shims while displaying environment details.
      if (item.source !== "bundled") {
        // Apple's developer shims can open the CLT installer even for --version.
        if (process.platform === "darwin") {
          const real = fs.realpathSync(file);
          if (real === "/usr/bin/git" || real === "/usr/bin/python3")
            return { ...item, status: "unknown" };
        }
        const fd = fs.openSync(file, "r");
        const magic = Buffer.alloc(4);
        try {
          fs.readSync(fd, magic);
        } finally {
          fs.closeSync(fd);
        }
        if (
          !["cffaedfe", "cafebabe", "cafebabf", "7f454c46"].includes(
            magic.toString("hex"),
          ) &&
          magic.toString("ascii", 0, 2) !== "MZ"
        )
          return { ...item, status: "unknown" };
      }
      let output: string;
      if (name === "npm" || name === "npx") {
        const node = runtime.components.node;
        if (
          item.source !== "bundled" ||
          node.source !== "bundled" ||
          !node.executablePath
        )
          return { ...item, status: "unknown" };
        const cli =
          process.platform === "win32"
            ? path.join(
                path.dirname(file),
                "node_modules/npm/bin",
                name + "-cli.js",
              )
            : file;
        if (!safe(cli)) return { ...item, status: "unknown" };
        output = await run(node.executablePath, [cli, "--version"]);
      } else if (/\.(cmd|bat|ps1)$/i.test(file)) {
        return { ...item, status: "unknown" };
      } else if (name === "shell" && process.platform === "win32") {
        output = await run(file, [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$PSVersionTable.PSVersion.ToString()",
        ]);
      } else {
        output = await run(
          file,
          name === "python" ? ["-I", "-S", "--version"] : ["--version"],
        );
      }
      const version = output
        .split("\n")[0]
        .match(/\b(?:v)?(\d+\.\d+(?:\.\d+)*(?:\.windows\.\d+)?)/)?.[1];
      return { ...item, version, status: version ? "available" : "unknown" };
    } catch (error) {
      return {
        ...item,
        status: (error as { killed?: boolean }).killed ? "timeout" : "failed",
      };
    }
  };
  const components = await Promise.all(items.map(probe));
  const uv = components.find((item) => item.component === "uv")!;
  const managed: Result = {
    component: "managedPython",
    source: "uv",
    status: "unavailable",
  };
  if (uv.status === "available" && uv.executablePath) {
    try {
      const installed = JSON.parse(
        await run(uv.executablePath, [
          "python",
          "list",
          "--only-installed",
          "--managed-python",
          "--offline",
          "--no-config",
          "--no-python-downloads",
          "--output-format",
          "json",
        ]),
      );
      if (!Array.isArray(installed)) throw new Error("Invalid uv inventory");
      const entry = installed[0];
      if (!entry) managed.status = "not-installed";
      else if (
        entry.path &&
        safe(entry.path) &&
        fs.statSync(entry.path).isFile()
      ) {
        fs.accessSync(entry.path, fs.constants.X_OK);
        managed.executablePath = entry.path;
        managed.version = entry.version;
        managed.status = entry.version ? "available" : "unknown";
      } else managed.status = "failed";
    } catch (error) {
      managed.status = (error as { killed?: boolean }).killed
        ? "timeout"
        : "failed";
    }
  }
  components.push(managed);
  return {
    platform: process.platform,
    architecture: process.arch,
    manifestValid: runtime.manifestValid,
    components,
  };
}
