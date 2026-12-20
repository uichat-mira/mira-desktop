import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import nodeLock from "./node-runtime.lock.json" with { type: "json" };
import terminalLock from "./terminal-runtime.lock.json" with { type: "json" };

export const hostTarget = process.platform + "-" + process.arch;
export const sha256File = file =>
  crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

export const macGitBinary = "terminal-runtime/git/libexec/git-core/git";
export const macGitLauncher = `#!/bin/sh
set -e
root=$(cd -P "$(dirname "$0")/.." && pwd)
export GIT_EXEC_PATH="$root/libexec/git-core"
export GIT_TEMPLATE_DIR="\${GIT_TEMPLATE_DIR:-$root/share/git-core/templates}"
exec "$GIT_EXEC_PATH/git" "$@"
`;

export const portableGitFiles = [
  "bash.exe", "chmod.exe", "cygpath.exe", "gzip.exe", "kill.exe", "patch.exe",
  "ps.exe", "sleep.exe", "tar.exe", "tee.exe", "unzip.exe", "which.exe", "msys-bz2-1.dll",
];
export const minGitFiles = [
  "sh.exe", "grep.exe", "sed.exe", "awk.exe", "find.exe", "xargs.exe",
  "msys-2.0.dll", "msys-intl-8.dll", "msys-iconv-2.dll", "msys-pcre-1.dll",
  "msys-gmp-10.dll", "msys-mpfr-6.dll", "msys-readline8.dll", "msys-gcc_s-seh-1.dll",
  "msys-ncursesw6.dll",
];

export function windowsToolHashes(plan, root) {
  const hashes = {};
  for (const name of [...portableGitFiles, ...minGitFiles]) {
    const relative = "terminal-runtime/git/usr/bin/" + name;
    const file = path.join(root, relative);
    verifyNativeEntry(plan, file);
    hashes[relative] = sha256File(file);
  }
  return hashes;
}

export function archiveOwner(name) {
  if (name === "npm" || name === "npx") return "node";
  return name === "uvx" ? "uv" : name;
}

export function selectTarget(target = hostTarget, lock = terminalLock) {
  const entry = lock.targets[target];
  if (!Object.hasOwn(lock.targets, target) || !nodeLock.platforms[target]) {
    throw new Error("Unsupported terminal target: " + target);
  }
  if (!entry.components) throw new Error("Terminal resources not configured: " + target);
  const [platform, architecture] = target.split("-");
  const win = platform === "win32";
  const { version, license, licenseUrl } = nodeLock;
  const components = {
    ...entry.components,
    node: { version, license, licenseUrl, ...nodeLock.platforms[target] },
  };
  const paths = {
    node: win ? "node-runtime/node.exe" : "node-runtime/node",
    npm: win ? "node-runtime/npm.cmd" : "node-runtime/npm",
    npx: win ? "node-runtime/npx.cmd" : "node-runtime/npx",
    git: win ? "terminal-runtime/git/cmd/git.exe" : "terminal-runtime/git/bin/git",
    uv: win ? "terminal-runtime/bin/uv.exe" : "terminal-runtime/bin/uv",
    ripgrep: win ? "terminal-runtime/bin/rg.exe" : "terminal-runtime/bin/rg",
  };
  paths.uvx = win ? "terminal-runtime/bin/uvx.exe" : "terminal-runtime/bin/uvx";
  paths.jq = win ? "terminal-runtime/bin/jq.exe" : "terminal-runtime/bin/jq";
  if (win) paths.bash = "terminal-runtime/git/usr/bin/bash.exe";
  for (const name of new Set(Object.keys(paths).map(archiveOwner))) {
    const c = components[name];
    if (!c?.version || !c.license || !c.licenseUrl || !c.archiveName ||
        !c.url?.endsWith("/" + c.archiveName) || !/^[a-f0-9]{64}$/.test(c.sha256)) {
      throw new Error("Invalid component lock: " + target + "/" + name);
    }
  }
  if (win && components.bash.gitVersion !== components.git.version) {
    throw new Error("PortableGit and MinGit must use the same release");
  }
  const gitDirs = win
    ? ["terminal-runtime/git/cmd", "terminal-runtime/git/mingw64/bin", "terminal-runtime/git/usr/bin"]
    : ["terminal-runtime/git/bin"];
  return {
    target, architecture, platform: win ? "windows" : platform, components, paths,
    pathOrder: ["node-runtime", "terminal-runtime/bin", ...gitDirs, "system"],
  };
}

export function cacheDirectory(root, plan) {
  return path.join(root, plan.target);
}

// Check the actual native entry points, not just the architecture in the lock.
export function verifyEntries(plan, root) {
  for (const [name, relative] of Object.entries(plan.paths)) {
    const file = path.join(root, relative);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Missing runtime entry: " + file);
    }
    if (name === "npm" || name === "npx") continue;
    if (name === "git" && plan.platform === "darwin") {
      if (fs.readFileSync(file, "utf8") !== macGitLauncher) throw new Error("Invalid Git launcher");
      verifyNativeEntry(plan, path.join(root, macGitBinary));
    } else {
      verifyNativeEntry(plan, file);
    }
  }
}

export function verifyNativeEntry(plan, file) {
  const header = Buffer.alloc(4096);
  const fd = fs.openSync(file, "r");
  let count;
  try {
    count = fs.readSync(fd, header);
  } finally {
    fs.closeSync(fd);
  }
  const pe = header.readUInt32LE(60);
  const valid = plan.platform === "windows"
    ? count >= 64 && header.readUInt16LE(0) === 0x5a4d && pe + 6 <= count &&
      header.readUInt32LE(pe) === 0x4550 && header.readUInt16LE(pe + 4) === 0x8664
    : count >= 32 && header.readUInt32LE(0) === 0xfeedfacf &&
      header.readUInt32LE(4) === (plan.architecture === "arm64" ? 0x100000c : 0x1000007);
  if (!valid) throw new Error("Wrong binary architecture for " + plan.target + ": " + file);
}

export function buildManifest(plan, root, versions, downloads, staged, sizes) {
  verifyEntries(plan, root);
  const components = {};
  for (const [name, runtimePath] of Object.entries(plan.paths)) {
    const npm = name === "npm" || name === "npx";
    const owner = archiveOwner(name);
    const source = plan.components[owner];
    const version = npm ? versions.npm : versions[name];
    if (!version || (!npm && version !== source.version)) {
      throw new Error("Runtime version mismatch for " + name + ": " + version);
    }
    components[name] = {
      component: name, version, runtimePath, architecture: plan.architecture,
      sourceUrl: source.url, archiveSha256: source.sha256,
      ...(name === "git" && plan.platform === "darwin" && {
        binarySha256: sha256File(path.join(root, macGitBinary)),
      }),
      ...(name === "bash" && { files: windowsToolHashes(plan, root) }),
      runtimeSha256: sha256File(path.join(root, runtimePath)),
      license: npm ? "Artistic-2.0 and bundled dependency licenses" : source.license,
      licenseUrl: npm ? "https://github.com/npm/cli/blob/v" + version + "/LICENSE" : source.licenseUrl,
      downloadSizeBytes: name === owner ? downloads[name] : 0,
      stagedSizeBytes: staged[name],
      ...(name !== owner && { distributedWith: owner }),
      ...(name === "git" && { distribution: plan.platform === "windows" ? "MinGit" : "Dugite Native" }),
    };
  }
  return { version: 1, platform: plan.platform, architecture: plan.architecture,
    components, pathOrder: [...plan.pathOrder], sizes };
}
