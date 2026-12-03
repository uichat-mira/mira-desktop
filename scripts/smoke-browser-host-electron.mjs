import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const ciIfSupported = args.has("--ci-if-supported");
const supportedCiRuntime = process.env.CI === "true" && process.platform === "win32";

if (ciIfSupported && !supportedCiRuntime) {
  process.stdout.write(
    "Browser Host Electron smoke skipped outside Windows CI; run pnpm smoke:browser-host:electron explicitly for a local native smoke.\n",
  );
  process.exit(0);
}

const require = createRequire(import.meta.url);
const electronExecutable = require("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const smokeFile = path.join(root, "electron", "browser-host.smoke.cjs");

const child = spawn(electronExecutable, [smokeFile], {
  cwd: root,
  env: {
    ...process.env,
    ELECTRON_ENABLE_LOGGING: "1",
  },
  stdio: "inherit",
});

const timeout = setTimeout(() => {
  child.kill();
}, 20_000);

child.on("error", (error) => {
  clearTimeout(timeout);
  console.error(error);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  clearTimeout(timeout);
  if (signal) {
    console.error(`Browser Host Electron smoke terminated by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
