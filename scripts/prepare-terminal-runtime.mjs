import { createRequire } from "node:module";
import { buildManifest, portableGitFiles, cacheDirectory, selectTarget, sha256File, verifyEntries } from "./terminal-runtime-contract.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");
const lock = selectTarget();
const cacheRoot = cacheDirectory(
  path.resolve(process.env.MIRA_TERMINAL_RUNTIME_CACHE_ROOT?.trim() ||
    path.join(projectRoot, ".local-runtimes", "terminal-dev")),
  lock,
);
const artifactsRoot = process.env.MIRA_TERMINAL_RUNTIME_ARTIFACTS_ROOT?.trim()
  ? path.resolve(process.env.MIRA_TERMINAL_RUNTIME_ARTIFACTS_ROOT.trim())
  : path.join(projectRoot, ".artifacts");
const nodeStageRoot = path.join(artifactsRoot, "node-runtime");
const terminalStageRoot = path.join(artifactsRoot, "terminal-runtime");
const offline = ["1", "true"].includes(
  process.env.MIRA_TERMINAL_RUNTIME_OFFLINE?.trim().toLowerCase() ?? "",
);

const ensureDir = (targetPath) => fs.mkdirSync(targetPath, { recursive: true });
const removeDir = (targetPath) =>
  fs.rmSync(targetPath, { recursive: true, force: true });
function toPowerShellLiteral(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function downloadFile(url, destinationPath) {
  const partialPath = `${destinationPath}.partial`;
  fs.rmSync(partialPath, { force: true });
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri ${toPowerShellLiteral(url)} -OutFile ${toPowerShellLiteral(partialPath)} -MaximumRedirection 5 -TimeoutSec 600`,
        ],
        { stdio: "inherit", windowsHide: true },
      );
      fs.renameSync(partialPath, destinationPath);
      return;
    } catch (error) {
      lastError = error;
      fs.rmSync(partialPath, { force: true });
      console.warn(`Runtime download attempt ${attempt}/3 failed: ${url}`);
    }
  }
  throw lastError;
}

async function ensureArchive(componentName, component) {
  const componentCacheRoot = path.join(cacheRoot, componentName, component.version);
  const archivePath = path.join(componentCacheRoot, component.archiveName);
  ensureDir(componentCacheRoot);

  if (fs.existsSync(archivePath)) {
    const actual = sha256File(archivePath);
    if (actual === component.sha256) {
      console.log(`Using verified cached ${componentName} archive: ${archivePath}`);
      return { archivePath, componentCacheRoot };
    }
    fs.rmSync(archivePath, { force: true });
    if (offline) {
      throw new Error(
        `Cached ${componentName} archive checksum mismatch in offline mode: ${actual}`,
      );
    }
  }

  if (offline) {
    throw new Error(`Missing verified ${componentName} archive in offline mode: ${archivePath}`);
  }

  console.log(`Downloading ${componentName} ${component.version}: ${component.url}`);
  downloadFile(component.url, archivePath);
  const actual = sha256File(archivePath);
  if (actual !== component.sha256) {
    fs.rmSync(archivePath, { force: true });
    throw new Error(
      `${componentName} archive checksum mismatch. Expected ${component.sha256}, received ${actual}.`,
    );
  }
  return { archivePath, componentCacheRoot };
}

function extractArchive(archivePath, componentCacheRoot) {
  const extractedRoot = path.join(componentCacheRoot, "extracted");
  // A marker cannot prove that the extracted files are still intact.
  removeDir(extractedRoot);
  ensureDir(extractedRoot);
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      // Windows PowerShell may load a PowerShell 7 Archive module from PSModulePath,
      // whose three-argument ExtractToDirectory overload is unavailable under .NET Framework.
      // The two-argument framework API extracts the already SHA-256-verified ZIP directly.
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory(${toPowerShellLiteral(archivePath)}, ${toPowerShellLiteral(extractedRoot)})`,
    ],
    { stdio: "inherit", windowsHide: true },
  );
  return extractedRoot;
}

function findFile(searchRoot, filename) {
  const entries = fs.readdirSync(searchRoot, { withFileTypes: true });
  for (const entry of entries) {
    const candidate = path.join(searchRoot, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) {
      return candidate;
    }
    if (entry.isDirectory()) {
      const nested = findFile(candidate, filename);
      if (nested) return nested;
    }
  }
  return null;
}

function findDirectoryContaining(searchRoot, filename) {
  const candidate = findFile(searchRoot, filename);
  return candidate ? path.dirname(candidate) : null;
}

function copyRequiredFile(sourceRoot, filename, destinationRoot) {
  const sourcePath = path.join(sourceRoot, filename);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Runtime archive is missing ${filename}: ${sourcePath}`);
  }
  fs.copyFileSync(sourcePath, path.join(destinationRoot, filename));
}

function stageNode(extractedRoot) {
  const nodeRoot = findDirectoryContaining(extractedRoot, "node.exe");
  if (!nodeRoot || !fs.existsSync(path.join(nodeRoot, "node_modules", "npm"))) {
    throw new Error(`Node archive is missing node.exe or the bundled npm runtime: ${extractedRoot}`);
  }

  removeDir(nodeStageRoot);
  ensureDir(nodeStageRoot);
  for (const filename of ["node.exe", "npm.cmd", "npx.cmd", "LICENSE"]) {
    copyRequiredFile(nodeRoot, filename, nodeStageRoot);
  }
  fs.cpSync(
    path.join(nodeRoot, "node_modules", "npm"),
    path.join(nodeStageRoot, "node_modules", "npm"),
    { recursive: true },
  );
}

function stageGit(extractedRoot) {
  const gitRoot = findDirectoryContaining(extractedRoot, "git-bash.exe") ??
    findDirectoryContaining(extractedRoot, "git-cmd.exe");
  const runtimeRoot = gitRoot ?? extractedRoot;
  const gitExecutable = path.join(runtimeRoot, "cmd", "git.exe");
  if (!fs.existsSync(gitExecutable)) {
    throw new Error(`MinGit archive is missing cmd/git.exe: ${extractedRoot}`);
  }
  fs.cpSync(runtimeRoot, path.join(terminalStageRoot, "git"), { recursive: true });
}

function stageWindowsTools(prepared) {
  // Use electron-builder's bundled extractor. Never run the PortableGit installer.
  const resolve = createRequire(import.meta.url);
  const { path7za } = createRequire(resolve.resolve("electron-builder"))("7zip-bin");
  const git = path.join(terminalStageRoot, "git");
  const licenses = path.join(terminalStageRoot, "licenses");
  ensureDir(licenses);
  const texts = {
    "usr/share/licenses/unzip/LICENSE": "unzip.txt",
    "mingw64/share/licenses/bzip2/LICENSE": "bzip2.txt",
    "mingw64/share/licenses/libiconv/COPYING": "GPL-3.0.txt",
  };
  const temp = path.join(prepared.bash.componentCacheRoot, "selected");
  removeDir(temp);
  const files = portableGitFiles.map(name => "usr/bin/" + name);
  execFileSync(path7za, ["x", "-y", "-o" + temp, prepared.bash.archivePath,
    ...[...files, ...Object.keys(texts)].map(file => path.normalize(file))],
    { windowsHide: true });
  for (const file of files) {
    fs.copyFileSync(path.join(temp, file), path.join(git, file), fs.constants.COPYFILE_EXCL);
  }
  for (const [file, dest] of Object.entries(texts)) {
    fs.copyFileSync(path.join(temp, file), path.join(licenses, dest));
  }
  fs.copyFileSync(path.join(__dirname, "macos-runtime-licenses/jq.txt"), path.join(licenses, "jq.txt"));
  fs.copyFileSync(prepared.jq.archivePath, path.join(terminalStageRoot, "bin/jq.exe"));
}

function stageStandaloneExecutable(extractedRoot, filename) {
  const sourcePath = findFile(extractedRoot, filename);
  if (!sourcePath) {
    throw new Error(`Runtime archive is missing ${filename}: ${extractedRoot}`);
  }
  fs.copyFileSync(sourcePath, path.join(terminalStageRoot, "bin", filename));
}

function directorySize(targetPath) {
  let total = 0;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    const candidate = path.join(targetPath, entry.name);
    total += entry.isDirectory() ? directorySize(candidate) : fs.statSync(candidate).size;
  }
  return total;
}

function commandVersion(command, args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

function writeNotices(npmVersion) {
  const components = lock.components;
  const contents = [
    "# Terminal Dev Runtime third-party notices",
    "",
    "The archives below are downloaded only during the build, verified with the pinned SHA-256, and redistributed inside Mira.",
    "",
    "| Component | Version | License | Source | SHA-256 |",
    "| --- | --- | --- | --- | --- |",
    ...Object.entries(components).map(
      ([name, component]) =>
        `| ${name} | ${component.version} | ${component.license} | ${component.url} | \`${component.sha256}\` |`,
    ),
    `| npm / npx | ${npmVersion} | Artistic-2.0 and bundled dependency licenses | distributed in ${components.node.url} | \`${components.node.sha256}\` |`,
    "",
    "PortableGit additions under git/usr/bin: " + portableGitFiles.join(", "),
    "Bash, coreutils, gzip, patch, tar and which use the GNU GPL. See licenses/ for GPLv3, bzip2, unzip and jq.",
    "MSYS2 runtime tools and libraries use their respective licenses. See git/LICENSE.txt and git/usr/share/licenses.",
    "Source recipes: https://github.com/git-for-windows/MSYS2-packages and https://github.com/msys2/MSYS2-packages",
    "Before redistribution supply matching sources, patches and build scripts for copyleft components.",
    "Node's archive supplies npm and npx; their license file is retained at `node-runtime/node_modules/npm/LICENSE`. MinGit retains its bundled component license files under the Git runtime directory.",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(terminalStageRoot, "THIRD_PARTY_NOTICES.md"), contents);
}

async function main() {
  fs.rmSync(path.join(terminalStageRoot, "manifest.json"), { force: true });
  const prepared = {};
  for (const [name, component] of Object.entries(lock.components)) {
    const cached = await ensureArchive(name, component);
    prepared[name] = {
      ...cached,
      extractedRoot: name === "bash" || name === "jq" ? null :
        extractArchive(cached.archivePath, cached.componentCacheRoot),
    };
  }

  removeDir(terminalStageRoot);
  ensureDir(path.join(terminalStageRoot, "bin"));
  stageNode(prepared.node.extractedRoot);
  stageGit(prepared.git.extractedRoot);
  stageWindowsTools(prepared);
  stageStandaloneExecutable(prepared.uv.extractedRoot, "uvx.exe");
  stageStandaloneExecutable(prepared.uv.extractedRoot, "uv.exe");
  stageStandaloneExecutable(prepared.ripgrep.extractedRoot, "rg.exe");

  verifyEntries(lock, artifactsRoot);
  const nodeVersion = commandVersion(path.join(nodeStageRoot, "node.exe"), ["--version"])
    .replace(/^v/, "");
  const npmVersion = commandVersion(path.join(nodeStageRoot, "node.exe"), [
    path.join(nodeStageRoot, "node_modules", "npm", "bin", "npm-cli.js"),
    "--version",
  ]);
  const gitVersion = commandVersion(path.join(terminalStageRoot, "git", "cmd", "git.exe"), [
    "--version",
  ]).replace(/^git version\s+/, "");
  const uvVersion = commandVersion(path.join(terminalStageRoot, "bin", "uv.exe"), [
    "--version",
  ]).replace(/^uv\s+/, "").split(/\s+/)[0];
  const ripgrepVersion = commandVersion(path.join(terminalStageRoot, "bin", "rg.exe"), [
    "--version",
  ]).split(/\s+/)[1];
  const uvxVersion = commandVersion(path.join(terminalStageRoot, "bin/uvx.exe"), ["--version"]).split(/\s+/)[1];
  const jqVersion = commandVersion(path.join(terminalStageRoot, "bin/jq.exe"), ["--version"]).replace(/^jq-/, "");
  const bashVersion = commandVersion(path.join(artifactsRoot, lock.paths.bash), ["--noprofile", "--norc", "-c",
    'printf "%s" "$BASH_VERSION"']).split("(")[0];
  writeNotices(npmVersion);

  const archiveSize = (name) => fs.statSync(prepared[name].archivePath).size;
  const nodeCoreSize = fs.statSync(path.join(nodeStageRoot, "node.exe")).size +
    fs.statSync(path.join(nodeStageRoot, "LICENSE")).size;
  const npmSize = directorySize(path.join(nodeStageRoot, "node_modules", "npm")) +
    fs.statSync(path.join(nodeStageRoot, "npm.cmd")).size;
  const fileSize = name => fs.statSync(path.join(artifactsRoot, lock.paths[name])).size;
  const bashSize = portableGitFiles.reduce((bytes, file) =>
    bytes + fs.statSync(path.join(terminalStageRoot, "git/usr/bin", file)).size, 0);
  const gitSize = directorySize(path.join(terminalStageRoot, "git")) - bashSize;
  const uvSize = fs.statSync(path.join(terminalStageRoot, "bin", "uv.exe")).size;
  const rgSize = fs.statSync(path.join(terminalStageRoot, "bin", "rg.exe")).size;

  const downloads = Object.fromEntries(
    Object.keys(prepared).map(name => [name, archiveSize(name)]),
  );
  const nodeBytes = directorySize(nodeStageRoot);
  const terminalBytes = directorySize(terminalStageRoot);
  const manifest = buildManifest(
    lock, artifactsRoot,
    { node: nodeVersion, npm: npmVersion, git: gitVersion, uv: uvVersion, ripgrep: ripgrepVersion,
      bash: bashVersion, jq: jqVersion, uvx: uvxVersion },
    downloads,
    {
      node: nodeCoreSize, npm: npmSize,
      npx: fs.statSync(path.join(nodeStageRoot, "npx.cmd")).size,
      git: gitSize, uv: uvSize, ripgrep: rgSize,
      bash: bashSize, jq: fileSize("jq"), uvx: fileSize("uvx"),
    },
    {
      nodeRuntimeStagedBytes: nodeBytes,
      terminalRuntimeStagedBytes: terminalBytes,
      totalStagedBytes: nodeBytes + terminalBytes,
      totalDownloadBytes: Object.values(downloads).reduce((sum, bytes) => sum + bytes, 0),
    },
  );
  fs.writeFileSync(
    path.join(terminalStageRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  console.log(`Prepared Node runtime: ${nodeStageRoot}`);
  console.log(`Prepared Terminal Dev Runtime: ${terminalStageRoot}`);
  console.log(JSON.stringify(manifest.sizes, null, 2));
}

if (process.platform === "darwin") {
  const { prepareMacTerminal } = await import("./prepare-macos-terminal.mjs");
  await prepareMacTerminal(lock, artifactsRoot, cacheRoot, offline);
} else {
  await main();
}
