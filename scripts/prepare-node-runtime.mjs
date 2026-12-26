import { sha256File, verifyNativeEntry } from "./terminal-runtime-contract.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");
const lockPath = path.join(__dirname, "node-runtime.lock.json");
const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const platformKey = `${process.platform}-${process.arch}`;
const platformEntry = lock.platforms[platformKey];
const artifactsRoot = process.env.MIRA_NODE_RUNTIME_ARTIFACTS_ROOT?.trim()
  ? path.resolve(process.env.MIRA_NODE_RUNTIME_ARTIFACTS_ROOT.trim())
  : path.join(projectRoot, ".artifacts");
const cacheRoot = process.env.MIRA_NODE_RUNTIME_CACHE_ROOT?.trim()
  ? path.resolve(process.env.MIRA_NODE_RUNTIME_CACHE_ROOT.trim())
  : path.join(projectRoot, ".local-runtimes", "node-runtime", platformKey);
const offline = ["1", "true"].includes(
  process.env.MIRA_NODE_RUNTIME_OFFLINE?.trim().toLowerCase() ?? "",
);

const ensureDir = (targetPath) => fs.mkdirSync(targetPath, { recursive: true });
const removeDir = (targetPath) =>
  fs.rmSync(targetPath, { recursive: true, force: true });

async function downloadFile(url, destinationPath, offline) {
  if (offline) {
    throw new Error(`Missing verified runtime archive in offline mode: ${destinationPath}`);
  }

  const partialPath = `${destinationPath}.partial`;
  fs.rmSync(partialPath, { force: true });
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(partialPath, buffer);
  fs.renameSync(partialPath, destinationPath);
}

export async function ensureArchive(component, cacheRoot, offline) {
  ensureDir(cacheRoot);
  const archivePath = path.join(cacheRoot, component.archiveName);

  if (fs.existsSync(archivePath)) {
    const actual = sha256File(archivePath);
    if (actual === component.sha256) {
      console.log(`Using verified cached archive: ${archivePath}`);
      return archivePath;
    }
    fs.rmSync(archivePath, { force: true });
    if (offline) {
      throw new Error(`Cached runtime archive checksum mismatch in offline mode: ${actual}`);
    }
  }

  console.log(`Downloading ${component.archiveName}: ${component.url}`);
  await downloadFile(component.url, archivePath, offline);
  const actual = sha256File(archivePath);
  if (actual !== component.sha256) {
    fs.rmSync(archivePath, { force: true });
    throw new Error(
      `${component.archiveName} archive checksum mismatch. Expected ${component.sha256}, received ${actual}.`,
    );
  }
  return archivePath;
}

export function extractArchive(archivePath, cacheRoot) {
  const extractedRoot = path.join(cacheRoot, "extracted");
  removeDir(extractedRoot);
  ensureDir(extractedRoot);
  execFileSync("tar", ["-xzf", archivePath, "-C", extractedRoot], { stdio: "inherit" });
  return extractedRoot;
}

export async function prepareNode(root = artifactsRoot, offlineOnly = false) {
  const nodeStageRoot = path.join(root, "node-runtime");
  if (process.platform !== "darwin" || !platformEntry) {
    throw new Error(
      `Node runtime preparation is not configured for ${platformKey}. Add an entry to scripts/node-runtime.lock.json.`,
    );
  }

  const archivePath = await ensureArchive(platformEntry, cacheRoot, offline || offlineOnly);
  const extractedRoot = extractArchive(archivePath, cacheRoot);
  const sourceRoot = path.join(extractedRoot, platformEntry.archiveName.replace(/\.tar\.gz$/, ""));
  const nodeBinary = path.join(sourceRoot, "bin", "node");
  if (!fs.existsSync(nodeBinary)) {
    throw new Error(`Node archive did not contain a node binary: ${extractedRoot}`);
  }

  removeDir(nodeStageRoot);
  ensureDir(nodeStageRoot);

  const stagedNode = path.join(nodeStageRoot, "node");
  fs.copyFileSync(nodeBinary, stagedNode);
  fs.chmodSync(stagedNode, 0o755);

  const licenseSource = path.join(path.dirname(path.dirname(nodeBinary)), "LICENSE");
  if (fs.existsSync(licenseSource)) {
    fs.copyFileSync(licenseSource, path.join(nodeStageRoot, "LICENSE"));
  }

  verifyNativeEntry({ platform: process.platform, architecture: process.arch, target: platformKey }, stagedNode);
  const version = execFileSync(stagedNode, ["--version"], { encoding: "utf8" })
    .trim()
    .replace(/^v/, "");

  if (version !== lock.version) throw new Error("Unexpected Node version: " + version);
  const manifest = {
    schemaVersion: 1,
    platform: process.platform,
    architecture: process.arch,
    version,
    runtimePath: "node-runtime/node",
    sourceUrl: platformEntry.url,
    archiveSha256: platformEntry.sha256,
    runtimeSha256: sha256File(stagedNode),
    license: lock.license,
    licenseUrl: lock.licenseUrl,
  };
  fs.writeFileSync(
    path.join(nodeStageRoot, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  console.log(`Prepared Node runtime: ${nodeStageRoot}`);
  console.log(`Node version: ${version}`);
  return { sourceRoot, archivePath, version };
}

if (import.meta.main) await prepareNode();
