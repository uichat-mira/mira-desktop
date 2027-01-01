import { connectorPackages, stagedSkillDirectory } from "../server/src/mcp/connector-packages.ts";
import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import net from "node:net";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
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

const skillSource = path.join(projectRoot, "server/src/skills");
const skillBundle = path.join(serverRoot, "skills");
const packages = JSON.parse(fs.readFileSync(path.join(skillSource, "bundled-files.json"), "utf8"));
const resources = Object.entries(packages).flatMap(([directory, files]) => files.map(file => directory + "/" + file));
const actual = fs.readdirSync(skillBundle, {recursive: true})
  .filter(file => !fs.lstatSync(path.join(skillBundle, file)).isDirectory())
  .map(file => file.split(path.sep).join("/"));
assert.deepEqual(actual.sort(), resources.sort(), "Unexpected bundled Skill files");
const digest = file => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
for (const file of resources) {
  assert.equal(digest(path.join(skillBundle, file)), digest(path.join(skillSource, file)), file);
}
console.log("Verified bundled Skill files and SHA-256:", resources.length);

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

// Loading the native addon alone does not exercise the macOS spawn-helper.
if (process.platform === 'darwin') {
  const pty = require('./node_modules/node-pty').spawn('/bin/sh', ['-c', 'exit 17']);
  const timer = setTimeout(() => {
    pty.kill();
    throw new Error('Staged node-pty did not exit');
  }, 10000);
  pty.onExit(({ exitCode, signal }) => {
    clearTimeout(timer);
    if (exitCode !== 17 || signal) throw new Error('Unexpected staged PTY exit: ' + exitCode);
    console.log('Staged macOS PTY spawn passed');
  });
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
const skillManifest = "---\nname: packaged-runtime-smoke\ndescription: >-\n  Verify standard\n  package loading.\nmetadata:\n  displayName: Packaged Runtime Smoke\n---\nRead-only smoke fixture.\n";
fs.writeFileSync(skillFile, skillManifest);
const invalidSkillDir = path.join(dirs.skills, "invalid-runtime-smoke");
fs.mkdirSync(invalidSkillDir);
fs.writeFileSync(path.join(invalidSkillDir, "SKILL.md"),
  "---\nname: invalid-runtime-smoke\ndescription: valid\ndescription: duplicate key\n---\nNever expose this.\n");
const password = randomUUID();
const listener = net.createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
const installDocuments = process.env.WENSHU_SMOKE_INSTALL === "1";
const env = {
  ...(installDocuments ? Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    ["UV_CACHE_DIR","UV_PYTHON_INSTALL_DIR"].includes(key))) : {}),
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
  UI_CHAT_ALLOW_BACKEND_REUSE: "0",
  UI_CHAT_ALLOW_DEFAULT_BOOTSTRAP: "1", SEED_ADMIN_USERNAME: "isolated-smoke",
  SEED_ADMIN_PASSWORD: password, JWT_SECRET: randomUUID(), SETTINGS_SECRET: randomUUID(),
  ...(packagedResources ? {UI_CHAT_DESKTOP_RESOURCES_ROOT: packagedResources} : {}),
};
const requestText = (route, method = "GET", body, token) => new Promise((resolve, reject) => {
  const data = body === undefined ? null : JSON.stringify(body);
  const req = http.request({
    hostname: "127.0.0.1", port, path: route, method,
    // Do not use the global agent: Node may have enabled HTTP_PROXY.
    agent: new http.Agent({keepAlive: false}),
    headers: {
      ...(data ? {"Content-Type": "application/json", "Content-Length": Buffer.byteLength(data)} : {}),
      ...(token ? {Authorization: "Bearer " + token} : {}),
    },
    timeout: route.endsWith("/install") ? 660000 : route.startsWith("/wenshu/") ? 50000 : 3000,
  }, response => {
    let result = "";
    response.setEncoding("utf8");
    response.on("data", chunk => {result += chunk;});
    response.on("end", () => {
      resolve({ status: response.statusCode, contentType: response.headers["content-type"], body: result });
    });
    response.on("error", reject);
  });
  req.on("timeout", () => req.destroy(new Error("HTTP smoke request timed out")));
  req.on("error", reject);
  req.end(data ?? undefined);
});
const request = async (...args) => {
  const response = await requestText(...args);
  return { status: response.status, body: JSON.parse(response.body) };
};

async function verifyApiDocs() {
  const page = await requestText("/api-docs/");
  assert.equal(page.status, 200);
  assert.match(page.contentType, /^text\/html/);
  const assets = [...page.body.matchAll(/(?:src|href)="\.\/(static\/[^"]+\.(?:js|css))"/g)].map(match => match[1]);
  assert.ok(assets.some(asset => asset.endsWith(".js")) && assets.some(asset => asset.endsWith(".css")));
  for (const asset of assets) {
    const response = await requestText("/api-docs/" + asset);
    assert.equal(response.status, 200, asset);
    assert.match(response.contentType, asset.endsWith(".css") ? /^text\/css/ : /javascript/, asset);
    assert.ok(response.body.length > 0, asset);
  }
  for (const file of ["server.cjs", "package.json"]) {
    assert.equal((await requestText("/api-docs/static/" + file)).status, 404, file);
  }
  console.log("Verified staged API documentation assets:", assets.length);
}

const logPath = path.join(fixture, "backend.log");
const logFd = fs.openSync(logPath, "w");
const backendStartedAt = performance.now();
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
  console.log("Staged backend health ready (ms): " + Math.round(performance.now() - backendStartedAt));
  await verifyApiDocs();
  const login = await request("/login", "POST", {username: "isolated-smoke", password});
  assert.equal(login.status, 200, "Staged backend login failed");
  assert.ok(login.body.data?.token, "Staged login did not issue a token");
  assert.ok(!fs.existsSync(path.join(serverRoot, "vivliostyle-runtime")), "Retired report runtime was staged");
  for (const name of ["tools/wenshu", "skills/docx", "skills/xlsx", "skills/pptx", "skills/pdf"]) {
    assert.ok(!fs.existsSync(path.join(serverRoot, name)), "Obsolete document resources: " + name);
  }
  for (const [method, route] of [
    ["GET", "/integrations/micro-apps"],
    ["PATCH", "/integrations/micro-apps/stale"],
    ["GET", "/integrations/capabilities/legacy/micro-app-binding"],
    ["PUT", "/integrations/capabilities/legacy/micro-app-binding"],
    ["GET", "/microapps/notion"],
    ["GET", "/microapps/github"],
    ["PUT", "/microapps/github"],
    ["GET", "/microapps/github/repositories"],
    ["POST", "/microapps/github/device-flow"],
    ["POST", "/microapps/github/device-flow/stale/poll"],
    ["POST", "/microapps/github/validate"],
    ["POST", "/microapps/github/disconnect"],
    ["GET", "/microapps/office-suite/skills/catalog"],
    ["POST", "/microapps/office-suite/create"],
    ["POST", "/microapps/office-suite/inspect"],
  ]) {
    const retired = await request(route, method, method === "POST" ? {} : undefined, login.body.data.token);
    assert.equal(retired.status, 404, "Retired route still registered: " + route);
  }
  for (const pkg of connectorPackages) {
    const target = stagedSkillDirectory(serverRoot, pkg);
    for (const {file} of pkg.skills) assert.ok(fs.existsSync(file), file);
    const files = dir => fs.readdirSync(dir, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => path.relative(dir, path.join(entry.parentPath, entry.name))).sort();
    const staged = files(target);
    assert.deepEqual(staged, files(pkg.directory), pkg.id);
    for (const name of staged) {
      assert.ok(fs.readFileSync(path.join(target, name)).equals(fs.readFileSync(path.join(pkg.directory, name))), name);
    }
  }
  const access = await request("/wenshu/agent", "GET", undefined, login.body.data.token);
  assert.equal(access.status, 200, "Document connector status unavailable");
  assert.equal(access.body.data.agentEnabled, false);
  const checked = await request("/wenshu/agent/check", "POST", {}, login.body.data.token);
  assert.equal(checked.body.data?.state, "python", "Clean profile must explicitly report missing Python");
  for (const name of ["wenshu-mcp.cjs","wenshu/deck.cjs","wenshu/pptx-sdk.cjs","wenshu/python/professional.py","wenshu/python/worker.py","wenshu/requirements.lock"]) {
    assert.ok(fs.existsSync(path.join(serverRoot,name)), "Missing document runtime file: "+name);
  }
  console.log("Staged WenShu connector starts without granting access or installing dependencies.");
  if (installDocuments) {
    const token = login.body.data.token;
    const installed = await request("/wenshu/agent/install","POST",{},token);
    assert.deepEqual(installed.body.data,{state:"ready",agentEnabled:false});
    for (const agentEnabled of [true,false]) {
      const updated = await request("/wenshu/agent","PUT",{agentEnabled},token);
      assert.deepEqual(updated.body.data,{state:"ready",agentEnabled});
    }
    console.log("WenShu clean install, self-check, grant and revocation passed.");
  }
  const anonymous = await request("/skills/catalog", "GET");
  assert.equal(anonymous.status, 401, "Skill catalog must remain authenticated");
  const catalog = await request("/skills/catalog", "GET", undefined, login.body.data.token);
  assert.equal(catalog.status, 200, "Staged Skill catalog failed");
  assert.ok(!catalog.body.data.skills.some(skill => ["fertility-assessment", "fertility-report"].includes(skill.id)),
    "Staged catalog exposed a retired report skill");
  const skill = catalog.body.data?.skills?.find(skill => skill.id === "packaged-runtime-smoke");
  assert.ok(skill, "Staged Skill catalog did not discover the standard manifest");
  assert.equal(skill.description, "Verify standard package loading.");
  assert.equal(skill.name, "Packaged Runtime Smoke");
  assert.ok(!catalog.body.data.skills.some(skill => skill.id === "invalid-runtime-smoke"),
    "Staged catalog exposed an invalid YAML manifest");
  for (const file of packages["content/wechat-article-layout"]) {
    const response = await request("/skills/wechat-article-layout/files/" + file, "GET", undefined, login.body.data.token);
    assert.equal(response.status, 200, file);
    assert.equal(response.body.data.content, fs.readFileSync(path.join(skillSource, "content/wechat-article-layout", file), "utf8"));
  }
  const resource = await request("/skills/packaged-runtime-smoke/files/SKILL.md", "GET", undefined, login.body.data.token);
  assert.equal(resource.status, 200, "Staged standard Skill resource read failed");
  assert.equal(resource.body.data?.content, skillManifest, "Staged Skill bytes changed");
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
