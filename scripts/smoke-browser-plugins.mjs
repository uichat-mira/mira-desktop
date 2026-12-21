import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageElectronShell } from "./electron-shell-staging.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const electron = createRequire(import.meta.url)("electron");
const folder = path.join(root, ".test-artifact");
await mkdir(folder, { recursive: true });
const work = await mkdtemp(path.join(folder, "browser-plugins-"));
const servers = [];
try {
  const shell = path.join(work, "shell");
  stageElectronShell(root, shell);
  for (const label of ["Alpha", "Beta"]) {
    const server = createServer((req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end('<!doctype html><h2>' + label + '</h2><h2 hidden>secret</h2><h2 contenteditable>private</h2><input value="draft">');
    });
    servers.push(server);
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  }
  const sites = servers.map(server => "http://127.0.0.1:" + server.address().port);
  for (const phase of ["install", "restart"]) {
    await new Promise((resolve, reject) => {
      const child = spawn(electron, [path.join(root, "electron/browser-plugins.smoke.cjs")], {
        env: { ...process.env, MIRA_PLUGIN_SMOKE: JSON.stringify({ work, shell, sites, phase }) },
        stdio: "inherit", timeout: 45000,
      });
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve() : reject(new Error(phase + " failed: " + code)));
    });
  }
} finally {
  for (const server of servers) server.close();
  await rm(work, { recursive: true, force: true, maxRetries: 3 });
}
