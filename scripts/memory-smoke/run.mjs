// Run from a checkout with desktop, server and Electron dependencies installed.
// Only screenshots and the local request log survive the temporary profile.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const src = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(src, "../..");
const server = path.join(root, "server");
const desktop = path.join(root, "desktop");
const out = path.join(root, ".test-artifact");
fs.mkdirSync(out, { recursive: true });
const evidence = fs.mkdtempSync(path.join(out, "memory-electron-"));
const dir = path.join(evidence, "work");
const ui = path.join(dir, "ui");
fs.mkdirSync(ui, { recursive: true });
const profile = path.join(dir, "profile");
console.log("Memory smoke evidence", evidence);
try {
  for (const file of [
    "host.ts",
    "env.ts",
    "e2e.cjs",
    "vitest.config.mjs",
    "ui/index.html",
    "ui/smoke.tsx",
  ])
    fs.copyFileSync(
      path.join(src, file),
      path.join(dir, file === "host.ts" ? "host.test.ts" : file),
    );
  fs.symlinkSync(path.join(desktop, "node_modules"), path.join(ui, "node_modules"), "junction");
  process.chdir(desktop);
  const require = createRequire(path.join(desktop, "package.json"));
  const { build } = require("vite");
  await build({
    root: ui,
    configFile: false,
    logLevel: "error",
    base: "./",
    cacheDir: path.join(dir, "cache"),
    resolve: { alias: { "@": path.join(desktop, "src") } },
    css: { postcss: desktop },
    esbuild: { jsx: "automatic" },
    build: { target: "esnext", minify: false, reportCompressedSize: false },
  });
  const result = spawnSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "run", "--config", path.join(dir, "vitest.config.mjs")],
    {
      cwd: server,
      stdio: "inherit",
      env: { ...process.env, NODE_ENV: "test" },
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  if (fs.existsSync(profile))
    for (const file of fs.readdirSync(profile)) {
      if (file.endsWith(".png") || file === "run.json")
        fs.copyFileSync(path.join(profile, file), path.join(evidence, file));
    }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
