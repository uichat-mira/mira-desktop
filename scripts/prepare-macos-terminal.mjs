import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildManifest, macGitLauncher, verifyEntries } from "./terminal-runtime-contract.mjs";
import { ensureArchive, extractArchive, prepareNode } from "./prepare-node-runtime.mjs";

const bytes = file => fs.statSync(file).size;

function treeBytes(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((total, item) => {
    const file = path.join(dir, item.name);
    return total + (item.isDirectory() ? treeBytes(file) : fs.lstatSync(file).size);
  }, 0);
}

function stageNpm(sourceRoot, nodeRoot) {
  const npm = "lib/node_modules/npm";
  fs.cpSync(path.join(sourceRoot, npm), path.join(nodeRoot, npm), {
    recursive: true, verbatimSymlinks: true,
  });
  for (const name of ["npm", "npx"]) {
    fs.symlinkSync(npm + "/bin/" + name + "-cli.js", path.join(nodeRoot, name));
  }
}

function stageTools(name, source, archive, cache, terminal) {
  const bin = path.join(terminal, "bin");
  if (name === "jq") {
    fs.copyFileSync(archive, path.join(bin, "jq"));
    // A shared /Applications install must work for non-owner accounts.
    // The verified executable contains no user data. Only its owner can write it.
    fs.chmodSync(path.join(bin, "jq"), 0o755);
    return;
  }
  const extracted = extractArchive(archive, cache);
  if (name === "git") {
    // Dugite co-locates the optional credential manager and its .NET runtime with Git.
    const helpers = path.join(extracted, "libexec/git-core");
    fs.cpSync(extracted, path.join(terminal, "git"), {
      recursive: true, verbatimSymlinks: true,
      filter: file => path.dirname(file) !== helpers ||
        /^(git(?!-credential-manager)(-|$)|scalar$|mergetools$)/.test(path.basename(file)),
    });
    // Dugite defaults to //libexec/git-core without an explicit exec path.
    const launcher = path.join(terminal, "git/bin/git");
    fs.unlinkSync(launcher);
    fs.writeFileSync(launcher, macGitLauncher, { mode: 0o755 });
    return;
  }
  const dir = path.join(extracted, source.archiveName.replace(/\.tar\.gz$/, ""));
  for (const file of name === "uv" ? ["uv", "uvx"] : ["rg"]) {
    fs.copyFileSync(path.join(dir, file), path.join(bin, file));
  }
}

export async function prepareMacTerminal(plan, root, cacheRoot, offline) {
  const terminal = path.join(root, "terminal-runtime");
  const nodeRoot = path.join(root, "node-runtime");
  fs.rmSync(terminal, { recursive: true, force: true });
  fs.mkdirSync(path.join(terminal, "bin"), { recursive: true });
  const node = await prepareNode(root, offline);
  const downloads = { node: bytes(node.archivePath) };
  const staged = { node: treeBytes(nodeRoot) };
  stageNpm(node.sourceRoot, nodeRoot);
  for (const [name, source] of Object.entries(plan.components)) {
    if (name === "node") continue;
    const cache = path.join(cacheRoot, name, source.version);
    const archive = await ensureArchive(source, cache, offline);
    downloads[name] = bytes(archive);
    stageTools(name, source, archive, cache, terminal);
  }

  verifyEntries(plan, root);
  const env = {
    PATH: [nodeRoot, path.join(terminal, "bin"), path.join(terminal, "git/bin"), "/usr/bin", "/bin"].join(":"),
    HOME: process.env.HOME, npm_config_update_notifier: "false",
  };
  const versions = {};
  for (const [name, relative] of Object.entries(plan.paths)) {
    const file = path.join(root, relative);
    const output = execFileSync(file, ["--version"], { env, encoding: "utf8" }).trim();
    versions[name] = output.replace(/^(git version |uvx? |ripgrep |jq-|v)/, "").split(/\s+/)[0];
    staged[name] ??= fs.lstatSync(file).size;
  }
  if (versions.npm !== versions.npx) throw new Error("Mismatched npm/npx versions");
  staged.npm += treeBytes(path.join(nodeRoot, "lib"));
  staged.git = treeBytes(path.join(terminal, "git"));

  fs.cpSync(new URL("./macos-runtime-licenses/", import.meta.url), path.join(terminal, "licenses"), { recursive: true });
  const notices = Object.entries(plan.components).map(([name, c]) =>
    "- " + name + " " + c.version + " (" + c.license + ") " + c.url + " " + c.licenseUrl);
  fs.writeFileSync(path.join(terminal, "THIRD_PARTY_NOTICES.md"),
    ["# macOS Terminal runtime", ...notices, "- npm/npx " + versions.npm + " bundled with Node. See node-runtime/lib/node_modules/npm/LICENSE.",
      "See licenses/ for component notices and corresponding source references.", ""].join("\n"));
  const nodeBytes = treeBytes(nodeRoot);
  const toolBytes = treeBytes(terminal);
  const manifest = buildManifest(plan, root, versions, downloads, staged, {
    nodeRuntimeStagedBytes: nodeBytes, terminalRuntimeStagedBytes: toolBytes,
    totalStagedBytes: nodeBytes + toolBytes,
    totalDownloadBytes: Object.values(downloads).reduce((total, size) => total + size, 0),
  });
  fs.writeFileSync(path.join(terminal, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log("Prepared", plan.target, versions, manifest.sizes);
}
