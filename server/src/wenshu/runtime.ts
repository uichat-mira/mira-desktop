import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runtimeDirectory } from "@ui-chat-mira/wenshu";

const execute = promisify(execFile);
export const runtimePython = (root: string) =>
  process.env.WENSHU_PYTHON ||
  path.join(
    root,
    "env",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );

// Only a local user's explicit install request may download dependencies.
export async function prepareRuntime(root: string, signal: AbortSignal) {
  if (process.env.WENSHU_PYTHON) throw Error("Externally managed Python");
  const options = { signal, timeout: 300000, windowsHide: true };
  const staged = path.resolve(
    path.dirname(process.execPath),
    "../terminal-runtime/bin/uv.exe",
  );
  const uv =
    process.platform === "win32" && fs.existsSync(staged) ? staged : "uv";
  await execute(
    uv,
    [
      "--no-config",
      "venv",
      "--python",
      "3.11",
      "--allow-existing",
      path.join(root, "env"),
    ],
    options,
  );
  await execute(
    uv,
    [
      "--no-config",
      "pip",
      "install",
      "--python",
      runtimePython(root),
      "--only-binary",
      ":all:",
      "--require-hashes",
      "--reinstall",
      "-r",
      path.join(runtimeDirectory, "requirements.lock"),
    ],
    options,
  );
}
