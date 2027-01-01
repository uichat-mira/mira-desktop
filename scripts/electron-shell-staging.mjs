import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parse } from "yaml";

// electron-builder.yml owns the production shell allowlist. Both packaging
// paths copy the exact same files; runtime.config.cjs comes from the payload.
export function getElectronShellFiles(projectRoot) {
  const config = parse(fs.readFileSync(path.join(projectRoot, "electron-builder.yml"), "utf8"));
  const files = config.files.filter(
    (entry) => typeof entry === "string" &&
      (/^[a-z0-9-]+\.cjs$/.test(entry) || entry === "package.json") &&
      entry !== "runtime.config.cjs",
  );
  for (const required of ["main.cjs", "preload.cjs", "package.json"]) {
    if (!files.includes(required)) throw new Error(`Missing Electron shell entry in builder config: ${required}`);
  }
  return files;
}

export function stageElectronShell(projectRoot, destination) {
  const files = getElectronShellFiles(projectRoot);
  fs.mkdirSync(destination, { recursive: true });
  for (const name of files) {
    fs.copyFileSync(path.join(projectRoot, "electron", name), path.join(destination, name));
  }
  fs.mkdirSync(path.join(destination, "terminal-zsh"), { recursive: true });
  fs.copyFileSync(path.join(projectRoot, "electron/terminal-zsh/.zshenv"), path.join(destination, "terminal-zsh/.zshenv"));
  for (const asset of ["xterm/lib/xterm.js", "xterm/css/xterm.css", "xterm/LICENSE", "addon-fit/lib/addon-fit.js", "addon-fit/LICENSE"]) {
    const target = path.join(destination, "terminal-assets", asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(projectRoot, "desktop/node_modules/@xterm", asset), target);
  }
  const runtime = path.dirname(createRequire(import.meta.url).resolve("quickjs-wasi/package.json"));
  for (const asset of ["quickjs.wasm", "LICENSE", "package.json", "dist/index.js", "dist/version.js", "dist/extensions.js", "dist/wasi-shim.js"]) {
    const target = path.join(destination, "plugin-runtime", asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(runtime, asset), target);
  }
  fs.copyFileSync(path.join(projectRoot, "electron-builder.yml"), path.join(destination, "electron-builder.yml"));
  console.log(`Staged Electron shell: ${files.join(", ")}`);
  return files;
}
