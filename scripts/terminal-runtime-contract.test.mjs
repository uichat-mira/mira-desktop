import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildManifest, macGitBinary, macGitLauncher, minGitFiles, portableGitFiles, cacheDirectory, selectTarget } from "./terminal-runtime-contract.mjs";
import { stageTerminalDevRuntime } from "./terminal-runtime-staging.js";
import nodeLock from "./node-runtime.lock.json" with { type: "json" };

const base = fileURLToPath(new URL("../.test-artifact/terminal-contract/", import.meta.url));
const targets = ["win32-x64", "darwin-x64", "darwin-arm64"];

function fixture(t, target) {
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "fixture-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const components = {};
  for (const name of ["git", "uv", "ripgrep", "jq"]) {
    const archiveName = name + "-" + target + ".zip";
    components[name] = {
      version: "1", archiveName, url: "https://example.invalid/" + archiveName,
      sha256: "a".repeat(64), license: "fixture", licenseUrl: "https://example.invalid/license",
    };
  }
  if (target === "win32-x64") components.bash = { ...components.git, gitVersion: "1" };
  const plan = selectTarget(target, { targets: { [target]: { components } } });
  const header = Buffer.alloc(128);
  if (target === "win32-x64") {
    header.write("MZ");
    header.writeUInt32LE(80, 60);
    header.write("PE", 80);
    header.writeUInt16LE(0x8664, 84);
  } else {
    header.writeUInt32LE(0xfeedfacf);
    header.writeUInt32LE(target === "darwin-x64" ? 0x1000007 : 0x100000c, 4);
  }
  for (const [name, relative] of Object.entries(plan.paths)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, ["npm", "npx"].includes(name) ? name : header);
  }
  if (plan.platform === "darwin") {
    const binary = path.join(root, macGitBinary);
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, header);
    fs.writeFileSync(path.join(root, plan.paths.git), macGitLauncher);
  }
  if (plan.platform === "windows") {
    for (const file of [...portableGitFiles, ...minGitFiles]) {
      fs.writeFileSync(path.join(root, "terminal-runtime/git/usr/bin", file), header);
    }
  }
  const versions = { bash: "1", node: nodeLock.version, npm: "11", git: "1", uv: "1", ripgrep: "1", uvx: "1", jq: "1" };
  const bytes = Object.fromEntries(Object.keys(plan.paths).map(name => [name, 128]));
  const build = () => buildManifest(plan, root, versions, bytes, bytes, {});
  const manifest = build();
  const save = () => fs.writeFileSync(path.join(root, "terminal-runtime/manifest.json"), JSON.stringify(manifest));
  save();
  const destinationRoot = path.join(root, "staged");
  const stage = () => stageTerminalDevRuntime({ artifactsRoot: root, destinationRoot, plan });
  return { root, plan, manifest, save, stage, versions, build, destinationRoot };
}

for (const target of targets) {
  test(target + " stages the v1 entries and preserves Node provenance", t => {
    const { stage, manifest, destinationRoot } = fixture(t, target);
    assert.deepEqual(stage(), manifest);
    assert.equal(manifest.platform, target.startsWith("win") ? "windows" : "darwin");
    assert.equal(manifest.architecture, target.split("-")[1]);
    assert.equal(manifest.components.node.archiveSha256, nodeLock.platforms[target].sha256);
    assert.equal(manifest.components.npx.distributedWith, "node");
    assert.equal(manifest.pathOrder.at(-1), "system");
    const expected = ["node", "npm", "npx", "git", "uv", "ripgrep"];
    expected.push("uvx", "jq");
    if (target === "win32-x64") expected.push("bash");
    assert.equal(manifest.components.uvx.archiveSha256, manifest.components.uv.archiveSha256);
    assert.equal(manifest.components.uvx.downloadSizeBytes, 0);
    assert.deepEqual(Object.keys(manifest.components), expected);
    for (const entry of Object.values(manifest.components)) {
      assert.ok(fs.existsSync(path.join(destinationRoot, entry.runtimePath)));
      assert.ok(manifest.pathOrder.includes(path.posix.dirname(entry.runtimePath)));
    }
  });
  test(target + " rejects relabelled native entries, missing and damaged files", t => {
    const { root, plan, stage, destinationRoot } = fixture(t, target);
    stage();
    const file = path.join(root, plan.paths.uv);
    fs.appendFileSync(file, "damaged");
    assert.throws(stage, /checksum mismatch/);
    assert.equal(fs.existsSync(path.join(destinationRoot, "terminal-runtime/manifest.json")), false);
    fs.writeFileSync(file, Buffer.alloc(128));
    assert.throws(stage, /architecture/);
    fs.unlinkSync(file);
    assert.throws(stage, /Missing runtime entry/);
  });
}

test("target selection separates caches and refuses incomplete targets", () => {
  assert.equal(new Set(targets.map(target => cacheDirectory(base, { target }))).size, 3);
  assert.equal(selectTarget("win32-x64").components.node.version, nodeLock.version);
  for (const target of targets.slice(1)) {
    assert.equal(selectTarget(target).components.node.sha256, nodeLock.platforms[target].sha256);
    assert.throws(() => selectTarget(target, { targets: { [target]: { components: null } } }), /not configured/);
  }
  assert.throws(() => selectTarget("linux-x64"), /Unsupported/);
  assert.throws(() => selectTarget("darwin-x64", { targets: { "darwin-x64": { components: {} } } }), /Invalid component/);
});

test("cross-architecture assets cannot be staged under a different target", t => {
  const intel = fixture(t, "darwin-x64");
  const arm = fixture(t, "darwin-arm64");
  fs.copyFileSync(path.join(intel.root, intel.plan.paths.node), path.join(arm.root, arm.plan.paths.node));
  assert.throws(arm.build, /architecture/);
  intel.manifest.architecture = "arm64";
  intel.save();
  assert.throws(intel.stage, /does not match/);
});

test("version drift, changed source and unexpected PATH fail", t => {
  const { build, versions, manifest, save, stage } = fixture(t, "win32-x64");
  versions.git = "other";
  assert.throws(build, /version mismatch/);
  manifest.components.git.archiveSha256 = "0".repeat(64);
  save();
  assert.throws(stage, /component: git/);
  manifest.pathOrder.unshift("../other");
  save();
  assert.throws(stage, /does not match/);
});

test("a missing manifest component is not repaired from PATH", t => {
  const { manifest, save, stage } = fixture(t, "darwin-arm64");
  delete manifest.components.npm;
  save();
  assert.throws(stage, /component: npm/);
});

test("macOS validates both Git launcher and native helper", t => {
  const { root, plan, stage } = fixture(t, "darwin-arm64");
  fs.appendFileSync(path.join(root, macGitBinary), "changed");
  assert.throws(stage, /Git binary checksum mismatch/);
  fs.appendFileSync(path.join(root, plan.paths.git), "changed");
  assert.throws(stage, /Invalid Git launcher/);
});

test("Windows rejects missing DLLs and damaged shell utilities before staging", t => {
  const { root, stage, plan } = fixture(t, "win32-x64");
  const bin = path.dirname(path.join(root, plan.paths.bash));
  stage();
  fs.appendFileSync(path.join(bin, "tar.exe"), "damage");
  assert.throws(stage, /Windows tool checksum mismatch.*tar.exe/);
  fs.unlinkSync(path.join(bin, "msys-bz2-1.dll"));
  assert.throws(stage, /msys-bz2-1.dll/);
  const components = { ...plan.components, bash: { ...plan.components.bash, gitVersion: "other" } };
  assert.throws(() => selectTarget(plan.target, { targets: { [plan.target]: { components } } }), /same release/);
});
