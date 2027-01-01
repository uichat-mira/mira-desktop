import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { selectTarget, verifyNativeEntry } from "./terminal-runtime-contract.mjs";
import { verifyManifest } from "./terminal-runtime-staging.js";

const plan = selectTarget();
if (plan.platform !== "darwin") throw new Error("Run on macOS with the target Node architecture");
const root = fs.realpathSync(process.argv[2] ?? ".artifacts/electron-app");
const manifest = verifyManifest(root, plan);
const base = path.resolve(".test-artifact");
fs.mkdirSync(base, { recursive: true });
const cwd = fs.mkdtempSync(path.join(base, "开发 套件-"));
const resources = path.join(cwd, "发行 资源");
const env = {
  HOME: cwd, DEVELOPER_DIR: path.join(cwd, "no-clt"), LANG: "en_US.UTF-8", GIT_TERMINAL_PROMPT: "0",
  PATH: plan.pathOrder.map(dir => dir === "system" ? "/usr/bin:/bin:/usr/sbin:/sbin" :
    path.join(resources, dir)).join(":"),
  npm_config_offline: "true", npm_config_update_notifier: "false",
};
function bash(script, ...args) {
  return execFileSync("/bin/bash", ["--noprofile", "--norc", "-ec", script, "bash", ...args],
    { env, cwd, encoding: "utf8", timeout: 60000 }).trim();
}

// otool is a build-host check. The packaged commands below only get the private and system PATH.
function audit(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      assert.ok(fs.realpathSync(file).startsWith(root + "/"), file);
    } else if (entry.isDirectory()) {
      audit(file);
    } else if (fs.statSync(file).mode & 0o111) {
      if (!execFileSync("/usr/bin/file", ["-b", file], { encoding: "utf8" }).includes("Mach-O")) continue;
      if (entry.name === "node") assert.equal(file, path.join(root, plan.paths.node));
      verifyNativeEntry(plan, file);
      const libs = execFileSync("/usr/bin/otool", ["-L", file], { encoding: "utf8" }).trim().split("\n").slice(1);
      for (const lib of libs) assert.match(lib.trim(), /^\/(usr\/lib|System\/Library)\//, file + lib);
      console.log(plan.architecture, path.relative(root, file), libs.length, "system dependencies");
    }
  }
}

try {
  fs.symlinkSync(root, resources);
  audit(path.join(root, "terminal-runtime"));
  audit(path.join(root, "node-runtime"));
  for (const [key, relative] of Object.entries(plan.paths)) {
    const cmd = path.basename(relative);
    assert.equal(bash('command -v "$1"', cmd), path.join(resources, relative));
    const version = bash('"$1" --version', cmd).split("\n")[0];
    assert.ok(version.includes(manifest.components[key].version), version);
    console.log(cmd, version);
  }
  assert.equal(bash("node -p process.arch"), plan.architecture);
  assert.equal(fs.realpathSync(bash("git --exec-path")), path.join(root, "terminal-runtime/git/libexec/git-core"));
  console.log(bash(`
    echo "$BASH_VERSION"
    git lfs version
    git init -q -b main
    test -f .git/hooks/pre-commit.sample
    echo '{"name":"dev02","version":"1.0.0"}' >package.json
    git add package.json
    git -c user.name=Test -c user.email=test@example.invalid commit -qm init
    git worktree add -q --detach "第二 工作树"
    rg -q dev02 "第二 工作树/package.json"
    jq -e '.name == "dev02"' package.json
    npm pkg get name | jq -e '. == "dev02"'
    mkdir -p node_modules/.bin
    ln -s "$(command -v node)" node_modules/.bin/probe
    npx --offline probe -p process.arch
    git -c core.quotePath=false worktree list
  `));
  if (process.argv[3]) {
    assert.equal(new URL(process.argv[3]).protocol, "https:");
    if (process.env.GIT_SSL_CAINFO) env.GIT_SSL_CAINFO = path.resolve(process.env.GIT_SSL_CAINFO);
    console.log(bash('git ls-remote --exit-code "$1" HEAD', process.argv[3]));
  } else {
    console.log("HTTPS not tested (pass a repository URL as the second argument)");
  }
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
