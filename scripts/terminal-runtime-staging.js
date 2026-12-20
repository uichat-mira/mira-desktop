import fs from "node:fs";
import path from "node:path";
import { archiveOwner, macGitBinary, selectTarget, sha256File, verifyEntries, windowsToolHashes } from "./terminal-runtime-contract.mjs";

export function verifyManifest(root, plan) {
  const file = path.join(root, "terminal-runtime", "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (manifest.version !== 1 || manifest.platform !== plan.platform ||
      manifest.architecture !== plan.architecture ||
      JSON.stringify(manifest.pathOrder) !== JSON.stringify(plan.pathOrder)) {
    throw new Error("Runtime manifest does not match " + plan.target);
  }
  verifyEntries(plan, root);
  for (const [name, relative] of Object.entries(plan.paths)) {
    const entry = manifest.components?.[name];
    const npm = name === "npm" || name === "npx";
    const source = plan.components[archiveOwner(name)];
    if (entry?.component !== name || entry.runtimePath !== relative ||
        entry.architecture !== plan.architecture || !entry.version || !entry.license || !entry.licenseUrl ||
        (npm ? entry.version !== manifest.components.npm.version : entry.version !== source.version) ||
        entry.sourceUrl !== source.url || entry.archiveSha256 !== source.sha256) {
      throw new Error("Invalid runtime manifest component: " + name);
    }
    if (name === "bash") {
      for (const [resource, hash] of Object.entries(windowsToolHashes(plan, root))) {
        if (entry.files?.[resource] !== hash) throw new Error("Windows tool checksum mismatch: " + resource);
      }
    }
    if (name === "git" && plan.platform === "darwin" &&
        entry.binarySha256 !== sha256File(path.join(root, macGitBinary))) {
      throw new Error("Git binary checksum mismatch");
    }
    if (sha256File(path.join(root, relative)) !== entry.runtimeSha256) {
      throw new Error("Runtime checksum mismatch: " + name);
    }
  }
  return manifest;
}

export function stageTerminalDevRuntime({ artifactsRoot, destinationRoot, plan = selectTarget() }) {
  const marker = path.join(destinationRoot, "terminal-runtime", "manifest.json");
  fs.rmSync(marker, { force: true });
  verifyManifest(artifactsRoot, plan);
  try {
    for (const name of ["node-runtime", "terminal-runtime"]) {
      const dest = path.join(destinationRoot, name);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.cpSync(path.join(artifactsRoot, name), dest, { recursive: true, verbatimSymlinks: true });
    }
    return verifyManifest(destinationRoot, plan);
  } catch (error) {
    fs.rmSync(marker, { force: true });
    throw error;
  }
}
