import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
const artifactRoot = path.join(root, ".test-artifact");
await mkdir(artifactRoot, { recursive: true });
const userData = await mkdtemp(path.join(artifactRoot, "browser-profile-smoke-"));
const server = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
  res.end("<!doctype html><title>Profile fixture</title><body style=\"background:#c02040;color:white\"><h1>Native observation fixture</h1><button>Continue</button></body>");
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const url = `http://127.0.0.1:${server.address().port}/profile`;

function run(file, phase = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(electronExecutable, [path.join(root, "electron", file)], {
      cwd: root,
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1", MIRA_BROWSER_SMOKE_USER_DATA: userData, MIRA_BROWSER_SMOKE_URL: url, MIRA_BROWSER_SMOKE_PHASE: phase, MIRA_BROWSER_SMOKE_NODE_PATH: process.execPath },
      stdio: "inherit",
    });
    const timeout = setTimeout(() => child.kill(), 30_000);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (code !== 0 || signal) reject(new Error(`${file} ${phase} exited: ${code ?? signal}`));
      else resolve();
    });
  });
}

try {
  await run("browser-host.smoke.cjs");
  await run("browser-observation.smoke.cjs");
  await run("browser-profile.smoke.cjs", "seed");
  await run("browser-profile.smoke.cjs", "verify");
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(userData, { recursive: true, force: true, maxRetries: 3 });
}
