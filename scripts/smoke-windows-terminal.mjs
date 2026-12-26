import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { selectTarget } from "./terminal-runtime-contract.mjs";
import { verifyManifest } from "./terminal-runtime-staging.js";

const plan = selectTarget();
if (plan.target !== "win32-x64") throw new Error("Requires Windows x64");
const root = fs.realpathSync(process.argv[2] ?? ".artifacts/electron-app");
const manifest = verifyManifest(root, plan);
const base = path.resolve(".test-artifact");
fs.mkdirSync(base, { recursive: true });
const cwd = fs.mkdtempSync(path.join(base, "开发 套件-"));
const system = process.env.SystemRoot;
const system32 = path.join(system, "System32");
const ps = path.join(system32, "WindowsPowerShell/v1.0/powershell.exe");
const dirs = plan.pathOrder.filter(dir => dir !== "system").map(dir => path.join(root, dir));
const env = {
  SystemRoot: system, WINDIR: system, ComSpec: path.join(system32, "cmd.exe"),
  PATH: [...dirs, system32, path.dirname(ps)].join(";"), PATHEXT: ".COM;.EXE;.BAT;.CMD",
  HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, TEMP: cwd, TMP: cwd,
  LANG: "en_US.UTF-8", npm_config_offline: "true", npm_config_update_notifier: "false",
  GIT_TERMINAL_PROMPT: "0",
};

function run(file, args, environment = env) {
  return execFileSync(file, args, { env: environment, cwd, encoding: "utf8", windowsHide: true, timeout: 90000 }).trim();
}
function powershell(script) {
  return run(ps, ["-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + script]);
}

try {
  const entries = Object.entries(plan.paths);
  const checks = entries.map(([, relative]) => {
    const command = path.parse(relative).name;
    return "(Get-Command " + command + " -CommandType Application).Source | Select-Object -First 1";
  });
  const sources = powershell(checks.join("; ")).split(/\r?\n/);
  for (const [i, [key, relative]] of entries.entries()) {
    const expected = path.join(root, relative);
    assert.equal(fs.realpathSync(sources[i]).toLowerCase(), expected.toLowerCase());
    const version = powershell("$v = & " + path.basename(relative) + " --version; if ($LASTEXITCODE) {throw $LASTEXITCODE}; $v | Select-Object -First 1");
    assert.ok(version.includes(manifest.components[key].version), key + ": " + version);
    console.log(sources[i], version);
  }

  console.log(powershell(`
    $aliases = @{ ps='Get-Process'; kill='Stop-Process'; sleep='Start-Sleep'; tee='Tee-Object' }
    foreach ($name in $aliases.Keys) {
      if ((Get-Command $name).Definition -ne $aliases[$name]) { throw $name }
      "$name -> $($aliases[$name])"
    }
    git init -q -b main
    Set-Content -Encoding ASCII input.txt 'item 7'
    git add input.txt
    git -c user.name=Test -c user.email=test@example.invalid commit -qm init
    git worktree add -q --detach '第二 工作树'
    if ($LASTEXITCODE -or !(Test-Path '第二 工作树/input.txt')) { throw 'worktree failed' }
    Compress-Archive -LiteralPath input.txt -DestinationPath sample.zip
    Set-Content -Encoding ASCII package.json '{"name":"dev03","version":"1.0.0"}'
    if ((npm pkg get name | ConvertFrom-Json) -ne 'dev03') { throw 'npm failed' }
    if ((npx --offline -c 'node -p process.arch') -ne 'x64') { throw 'npx failed' }
    'npm and npx offline passed'
    rg '^item' input.txt
    if ($LASTEXITCODE) { throw 'rg failed' }
  `));
  // Strip even System32 from Bash's PATH so Windows find, tar and WSL cannot mask gaps.
  const result = run(path.join(root, plan.paths.bash), ["-c", `
    set -eu -o pipefail
    if shopt -qo posix; then exit 1; fi
    echo "BASH_VERSION=$BASH_VERSION posix=off"
    for tool in grep sed awk find xargs chmod cygpath gzip kill patch ps sleep tar tee unzip which; do
      type -P "$tool" >/dev/null
    done
    test "$(find '第二 工作树' -name input.txt -print0 | xargs -0 grep item | sed 's/item/value/' | awk '{print $2}' | tee result)" = 7
    test "$(jq -n '3+4')" = 7
    test "$(cygpath -u "$(cygpath -w "$PWD")")" = "$PWD"
    tar -czf sample.tar.gz input.txt
    test "$(tar -xOzf sample.tar.gz)" = "$(cat input.txt)"
    test "$(unzip -p sample.zip input.txt)" = "$(cat input.txt)"
    chmod +x result
    patch --version
    sleep 0
    which bash
    echo "pipeline, paths, tar/gzip and unzip passed"
  `], { ...env, PATH: dirs.join(";") });
  assert.ok(result.includes("BASH_VERSION=" + manifest.components.bash.version));
  console.log(result);
} finally {
  fs.rmSync(cwd, { recursive: true, force: true });
}
