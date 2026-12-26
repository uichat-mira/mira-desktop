import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { stageElectronShell, getElectronShellFiles } from "./electron-shell-staging.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("both packagers share the builder allowlist and stage all production shell dependencies", () => {
  const artifactRoot = path.join(root, ".test-artifact");
  fs.mkdirSync(artifactRoot, { recursive: true });
  const staged = fs.mkdtempSync(path.join(artifactRoot, "electron-shell-"));
  try {
    const files = stageElectronShell(root, staged);
    assert.deepEqual(files, getElectronShellFiles(root));
    assert.ok(fs.existsSync(path.join(staged, "terminal-zsh/.zshenv")));
    for (const name of ["window-shell.cjs", "browser-host.cjs", "browser-plugins.cjs", "browser-plugin-worker.cjs", "browser-plugin-page.cjs", "browser-observe.cjs", "browser-native-action.cjs", "workspace-files.cjs", "user-terminal.cjs", "user-terminal-worker.cjs", "user-terminal-view.cjs"]) {
      assert.ok(files.includes(name), `Missing production module: ${name}`);
    }
    // All literal local CJS dependencies of the staged shell must be present.
    // dev-backend.cjs is intentionally reachable only through Main's dev branch.
    for (const name of files.filter(file => file.endsWith(".cjs"))) {
      const source = fs.readFileSync(path.join(staged, name), "utf8");
      for (const match of source.matchAll(/require\(\s*["']\.\/([a-z0-9-]+\.cjs)["']\s*\)/g)) {
        if (name === "main.cjs" && match[1] === "dev-backend.cjs") continue;
        assert.ok(files.includes(match[1]), `${name} requires unstaged ${match[1]}`);
      }
      assert.deepEqual(fs.readFileSync(path.join(staged, name)), fs.readFileSync(path.join(root, "electron", name)));
    }
    assert.ok(fs.statSync(path.join(staged, "plugin-runtime", "quickjs.wasm")).size > 0);
    const requireStaged = createRequire(path.join(staged, "main.cjs"));
    assert.equal(typeof requireStaged("./browser-host.cjs").createDesktopBrowserHost, "function");
    assert.equal(typeof requireStaged("./browser-observe.cjs").observePageSelection, "function");
    assert.ok(!files.includes("browser-interact.cjs"));
    assert.equal(typeof requireStaged("./browser-native-action.cjs").nativeAction,"function");
    assert.equal(typeof requireStaged("./workspace-files.cjs").attachWorkspaceFileIpc, "function");
    assert.equal(typeof requireStaged("./window-shell.cjs").getWindowShellOptions, "function");
    assert.equal(fs.existsSync(path.join(staged, "dev-backend.cjs")), false);
    assert.ok(!fs.readdirSync(staged).some(name => /\.(test|smoke)\.cjs$/.test(name)));
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
});
