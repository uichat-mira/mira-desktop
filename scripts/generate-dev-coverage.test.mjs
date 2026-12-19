import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const names = ["test-report.json", "coverage-report.json"];
function fixture(t) {
  const tmp = path.join(root, ".test-artifact");
  fs.mkdirSync(tmp, { recursive: true });
  const dir = fs.mkdtempSync(path.join(tmp, "dev-report-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  fs.copyFileSync(path.join(root, "scripts/generate-dev-coverage.js"), path.join(dir, "scripts/generate-dev-coverage.js"));
  fs.writeFileSync(path.join(dir, "scripts/generate-test-report.js"), 'throw new Error("unexpected full report generation");');
  return {dir, run: (...args) => execFileSync(process.execPath, ["scripts/generate-dev-coverage.js", ...args], { cwd: dir, encoding: "utf8" })};
}
test("fresh checkout does not generate reports and creates static mounts", t => {
  const {dir, run} = fixture(t);
  assert.match(run(), /pnpm test:report/);
  for (const scope of ["client", "server"]) assert.deepEqual(fs.readdirSync(path.join(dir, "server", `${scope}-coverage`)), []);
});
test("sync copies the real report snapshots without running tests", t => {
  const {dir, run} = fixture(t);
  for (const scope of ["desktop", "server"]) {
    const dest = path.join(dir, scope, "test-report");
    fs.mkdirSync(dest, {recursive:true});
    for (const name of names) fs.writeFileSync(path.join(dest, name), JSON.stringify({scope}));
  }
  run();
  for (const [source, target] of [["desktop", "client"], ["server", "server"]]) for (const name of names) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "server", `${target}-coverage`, name))), {scope: source});
});
test("explicit generation uses the official runner and syncs the output", t => {
  const {dir, run} = fixture(t);
  fs.writeFileSync(path.join(dir, "scripts/generate-test-report.js"), `import fs from "node:fs"; for (const scope of ["desktop", "server"]) { fs.mkdirSync(scope+"/test-report",{recursive:true}); for (const name of ${JSON.stringify(names)}) fs.writeFileSync(scope+"/test-report/"+name, JSON.stringify({scope})); }`);
  run("--test");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "server/client-coverage/test-report.json"))), {scope:"desktop"});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "server/server-coverage/test-report.json"))), {scope:"server"});
});
