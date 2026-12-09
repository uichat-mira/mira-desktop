import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import net from "node:net";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");
const packagedResources = process.argv[2] ? path.resolve(process.argv[2]) : null;
const serverRoot = packagedResources ? path.join(packagedResources, "server") : path.join(projectRoot, ".artifacts", "server-bundle");
const stagedNodeBinary = process.platform === "win32" ? "node.exe" : "node";
const stagedNode = path.join(
  packagedResources ?? path.join(projectRoot, ".artifacts"),
  "node-runtime",
  stagedNodeBinary,
);
const stagedServerEntry = path.join(serverRoot, "server.cjs");

for (const [label, targetPath] of [
  ["staged Node runtime", stagedNode],
  ["staged server bundle", serverRoot],
  ["staged server entry", stagedServerEntry],
  ["staged better-sqlite3 package", path.join(serverRoot, "node_modules", "better-sqlite3")],
]) {
  if (!fs.existsSync(targetPath)) {
    throw new Error(`Missing ${label}: ${targetPath}`);
  }
}

const probe = String.raw`
const Database = require('better-sqlite3');
const db = new Database(':memory:');
try {
  db.exec('create table smoke_test (value integer not null)');
  db.prepare('insert into smoke_test (value) values (?)').run(1);
  const row = db.prepare('select value from smoke_test limit 1').get();
  if (!row || row.value !== 1) {
    throw new Error('better-sqlite3 query smoke returned an unexpected result');
  }
  console.log(JSON.stringify({
    node: process.version,
    modulesAbi: process.versions.modules,
    betterSqlite3: 'ok',
  }));
} finally {
  db.close();
}
`;

const stagedServerSource = fs.readFileSync(stagedServerEntry, "utf8");

for (const requiredMarker of [
  "/forge/meta",
  "Forge runtime initialized under Mira Server lifecycle",
]) {
  if (!stagedServerSource.includes(requiredMarker)) {
    throw new Error(
      `Staged server bundle is missing integrated Forge marker: ${requiredMarker}`,
    );
  }
}

for (const forbiddenMarker of [
  "47831",
  "MIRA_FORGE_STATE_FILE",
  ".mira-forge",
]) {
  if (stagedServerSource.includes(forbiddenMarker)) {
    throw new Error(
      `Staged server bundle still contains legacy Forge runtime marker: ${forbiddenMarker}`,
    );
  }
}

console.log("Staged server Forge cutover smoke passed.");

console.log(`Build Node: ${process.version} (ABI ${process.versions.modules})`);
console.log(`Staged Node: ${stagedNode}`);
execFileSync(stagedNode, ["-e", probe], {
  cwd: serverRoot,
  stdio: "inherit",
  windowsHide: true,
});
console.log("Staged server native runtime smoke passed.");

// Prove native ESM resolution with the staged Node, not the workspace loader.
// A fresh manifest also exercises the public Pi Skill APIs (no model or tools).
const esmProbe = String.raw`
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const url = import.meta.resolve("@ui-chat-mira/pi-coding-runtime");
const expected = path.join(process.cwd(), "node_modules", "@ui-chat-mira", "pi-coding-runtime", "index.js");
assert.equal(fs.realpathSync(fileURLToPath(url)), fs.realpathSync(expected));
const {parseFrontmatter, loadSkills, formatSkillsForPrompt} = await import(url);
const file = process.argv[1];
const raw = fs.readFileSync(file, "utf8");
const {frontmatter} = parseFrontmatter(raw);
assert.equal(frontmatter.name, "packaged-runtime-smoke");
assert.match(frontmatter.description, /native package/);
const {skills, diagnostics} = loadSkills({
  cwd: path.dirname(file), agentDir: path.dirname(file), skillPaths: [file], includeDefaults: false,
});
assert.equal(diagnostics.length, 0);
assert.equal(skills.length, 1);
assert.equal(skills[0].name, "packaged-runtime-smoke");
assert.match(formatSkillsForPrompt(skills), /packaged-runtime-smoke/);
console.log("Staged native Pi Skill API smoke passed.");
`;

const fixtures = path.join(projectRoot, ".test-artifact", "staged-server-runtime");
fs.mkdirSync(fixtures, {recursive: true});
const fixture = fs.mkdtempSync(path.join(fixtures, "smoke-"));
const dirs = Object.fromEntries(["home", "data", "logs", "workspace", "attachments", "skills", "tmp"].map(name => {
  const directory = path.join(fixture, name);
  fs.mkdirSync(directory, {recursive: true});
  return [name, directory];
}));
const skillDir = path.join(dirs.skills, "packaged-runtime-smoke");
fs.mkdirSync(skillDir);
const skillFile = path.join(skillDir, "SKILL.md");
fs.writeFileSync(skillFile, "---\nname: packaged-runtime-smoke\ndescription: Verify native package loading.\n---\nRead-only smoke fixture.\n");
const nonce = randomUUID();
const password = randomUUID();
const pipe = process.platform === "win32" ? "\\\\.\\pipe\\mira-stage-" + nonce : path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "mira-stage-" + nonce.slice(0, 12) + ".sock");
const listener = net.createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "SYSTEMDRIVE", "LANG"].includes(key.toUpperCase()))),
  HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: dirs.home, LOCALAPPDATA: dirs.home,
  TMPDIR: dirs.tmp, TEMP: dirs.tmp, TMP: dirs.tmp,
  NODE_ENV: "production", UI_CHAT_BACKEND_HOST: "127.0.0.1", UI_CHAT_BACKEND_PORT: String(port),
  UI_CHAT_BACKEND_URL: "http://127.0.0.1:" + port,
  DATABASE_URL: "file:" + path.join(dirs.data, "smoke.sqlite"),
  UI_CHAT_DATABASE_DIR: dirs.data, UI_CHAT_LOG_DIR: dirs.logs,
  UI_CHAT_ATTACHMENTS_DIR: dirs.attachments, UI_CHAT_WORKSPACE_ROOT: dirs.workspace,
  MIRA_USER_SKILLS_ROOT: dirs.skills, MIRA_SKILLS_ROOT: path.join(serverRoot, "skills"),
  UI_CHAT_WEBBRIDGE_PIPE: pipe, UI_CHAT_ALLOW_BACKEND_REUSE: "0",
  UI_CHAT_ALLOW_DEFAULT_BOOTSTRAP: "1", SEED_ADMIN_USERNAME: "isolated-smoke",
  SEED_ADMIN_PASSWORD: password, JWT_SECRET: randomUUID(), SETTINGS_SECRET: randomUUID(),
  ...(packagedResources ? {UI_CHAT_DESKTOP_RESOURCES_ROOT: packagedResources} : {}),
};
const request = (route, method = "GET", body, token) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const req = http.request({
    hostname: "127.0.0.1", port, path: route, method,
    // Do not use the global agent: Node may have enabled HTTP_PROXY.
    agent: new http.Agent({keepAlive: false}),
    headers: {
      ...(data ? {"Content-Type": "application/json", "Content-Length": Buffer.byteLength(data)} : {}),
      ...(token ? {Authorization: "Bearer " + token} : {}),
    },
    timeout: 3000,
  }, response => {
    let result = "";
    response.setEncoding("utf8");
    response.on("data", chunk => {result += chunk;});
    response.on("end", () => {
      try { resolve({status: response.statusCode, body: JSON.parse(result)}); }
      catch (error) { reject(error); }
    });
    response.on("error", reject);
  });
  req.on("timeout", () => req.destroy(new Error("HTTP smoke request timed out")));
  req.on("error", reject);
  req.end(data ?? undefined);
});
execFileSync(stagedNode, ["--input-type=module", "-e", esmProbe, skillFile], {
  cwd: serverRoot, env, stdio: "inherit", windowsHide: true, timeout: 30000,
});
const logPath = path.join(fixture, "backend.log");
const logFd = fs.openSync(logPath, "w");
const child = spawn(stagedNode, [stagedServerEntry], {
  cwd: serverRoot, env, stdio: ["ignore", logFd, logFd], windowsHide: true,
});
fs.closeSync(logFd);
let childError;
child.on("error", error => {childError = error;});
const closed = once(child, "close").catch(() => []);
try {
  const deadline = Date.now() + 30000;
  let ready = false;
  let lastHealth = "no response";
  while (Date.now() < deadline) {
    if (childError) throw childError;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("Staged backend exited before health: " + child.exitCode);
    try {
      const health = await request("/health");
      if (health.status === 200) {ready = true; break;}
      lastHealth = "HTTP " + health.status;
    } catch (error) {lastHealth = String(error.message ?? error);}
    await delay(200);
  }
  assert.equal(ready, true, "Staged backend did not return HTTP 200: " + lastHealth);
  const login = await request("/login", "POST", {username: "isolated-smoke", password});
  assert.equal(login.status, 200, "Staged backend login failed");
  assert.ok(login.body.data?.token, "Staged login did not issue a token");
  const catalog = await request("/skills/catalog", "GET", undefined, login.body.data.token);
  assert.equal(catalog.status, 200, "Staged Skill catalog failed");
  assert.ok(catalog.body.data?.skills?.some(skill => skill.id === "packaged-runtime-smoke"),
    "Staged Skill catalog did not discover the real native manifest");
  console.log("Staged backend HTTP 200 and authenticated Skill catalog smoke passed.");
} catch (error) {
  console.error("Staged backend smoke log:", logPath);
  throw error;
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await Promise.race([closed, delay(5000, undefined, {ref: false})]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await closed;
  }
}
