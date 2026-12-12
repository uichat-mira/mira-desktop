/** Run with the actual bundled Node executable, from an isolated data directory.
 * The backend is the packaged server.cjs, and model configuration uses its
 * existing authenticated HTTP API. No application data or credentials are
 * exported. This file is a test harness, not a packaged application module.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const { randomUUID } = require("node:crypto");

function request(port, method, endpoint, body, token) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      hostname: "127.0.0.1", port, method, path: endpoint, agent: false,
      headers: {
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(endpoint + " HTTP " + res.statusCode));
        }
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
        catch (error) { reject(error); }
      });
      res.on("error", reject);
    });
    req.setTimeout(5_000, () => req.destroy(new Error("Local request timeout")));
    req.on("error", reject);
    req.end(payload);
  });
}

async function availablePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

async function main() {
  const [resourcesArg, fixtureArg] = process.argv.slice(2);
  assert.ok(resourcesArg && fixtureArg);
  const resources = fs.realpathSync(resourcesArg);
  const fixture = fs.realpathSync(fixtureArg);
  // A disposable directory only, not a pre-existing application data folder.
  assert.equal(fs.readdirSync(fixture).length, 0);
  assert.ok(fixture.split(path.sep).includes(".test-artifact"));
  const model = process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  const connection = process.env.RESEARCH_BASE_URL;
  const authorization = process.env.RESEARCH_API_KEY;
  assert.ok(model && connection && authorization, "Existing authorized research connection required");
  const endpoint = new URL(connection);
  assert.equal(endpoint.protocol, "https:");
  assert.ok(!endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash);
  const runtime = path.join(resources, "node-runtime", process.platform === "win32" ? "node.exe" : "node");
  assert.equal(fs.realpathSync(process.execPath), fs.realpathSync(runtime));
  const port = await availablePort();
  const username = "agt077-smoke";
  const password = randomUUID();
  const home = path.join(fixture, "home");
  fs.mkdirSync(home);
  for (const dir of ["data", "logs", "attachments"]) fs.mkdirSync(path.join(fixture, dir));
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    DATABASE_URL: "file:" + path.join(fixture, "data", "smoke.sqlite"), UI_CHAT_DATABASE_DIR: path.join(fixture, "data"),
    UI_CHAT_LOG_DIR: path.join(fixture, "logs"), UI_CHAT_ATTACHMENTS_DIR: path.join(fixture, "attachments"),
    UI_CHAT_BACKEND_HOST: "127.0.0.1", UI_CHAT_BACKEND_PORT: String(port),
    UI_CHAT_DESKTOP_RESOURCES_ROOT: resources, SEED_ADMIN_USERNAME: username,
    SEED_ADMIN_PASSWORD: password, JWT_SECRET: randomUUID(), SETTINGS_SECRET: randomUUID(),
    UI_CHAT_ALLOW_BACKEND_REUSE: "0",
  });
  process.chdir(path.join(resources, "server"));
  const backend = require(path.join(resources, "server", "server.cjs"));
  assert.equal(typeof backend.openConfiguredDurableMainCandidate, "function");
  const deadline = Date.now() + 30_000;
  for (;;) {
    try { await request(port, "GET", "/health"); break; }
    catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  const login = (await request(port, "POST", "/login", { username, password })).data;
  assert.ok(login.token && login.user.id);
  await request(port, "PUT", "/providers/model-settings/import", {
    format: "uichat-mira-model-settings", version: 1, exportedAt: new Date().toISOString(),
    connections: [{
      id: "agt077-bundled-fixture", templateCode: "openai-compatible-custom",
      providerCode: null, displayName: "AGT-077 isolated fixture", baseUrl: connection, apiKey: authorization,
    }],
    assignments: [{
      type: "llm", name: model, providerConnectionId: "agt077-bundled-fixture",
      remoteModelId: model, params: { maxTokens: 1024, contextWindow: 128000, temperature: 0.2 },
    }],
  }, login.token);
  const marker = "REF-" + randomUUID().slice(0, 8);
  const scope = { storageRoot: path.join(fixture, "durable"), owner: { userId: login.user.id, runId: "bundled-smoke" } };
  let session;
  let firstIds;
  let conversationId;
  let usage;
  try {
    for (const phase of ["start", "resume"]) {
      session = await backend.openConfiguredDurableMainCandidate(scope);
      const ctx = session.context;
      const before = (await session.conversation.context(ctx)).entries;
      if (phase === "start") {
        assert.equal(before.length, 0);
        conversationId = session.conversation.id;
      } else {
        assert.equal(session.conversation.id, conversationId);
        assert.deepEqual(before.map(e => e.id), firstIds);
      }
      const submission = await session.conversation.submit({
        type: "input", requestId: phase,
        content: phase === "start" ? "My reference code is " + marker + ". Repeat it."
          : "What was my earlier reference code?",
      }, ctx);
      const result = await submission.wait(ctx);
      assert.equal(result.status, "done");
      const entries = (await session.conversation.context(ctx)).entries;
      const answer = entries.find(e => e.id === result.answer);
      const text = answer?.model?.flatMap(m => m.role === "assistant" ? m.content : [])
        .filter(p => p.type === "text").map(p => p.text).join("\n") ?? "";
      assert.ok(text.includes(marker));
      if (phase === "start") firstIds = entries.map(e => e.id);
      usage = await session.harness.usage(ctx);
      await session.close();
      session = undefined;
    }
  } finally {
    await session?.close();
  }
  await request(port, "GET", "/health");
  const report = { pass: true, platform: process.platform, arch: process.arch, node: process.version,
    abi: process.versions.modules, model, conversationId, firstIds, healthBeforeAfter: true, usage };
  fs.writeFileSync(path.join(fixture, "report.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify(report));
  process.kill(process.pid, "SIGTERM");
}
const deadline = setTimeout(() => { console.error("Bundled Durable smoke deadline exceeded"); process.exit(2); }, 120_000);
main().catch(error => {
  clearTimeout(deadline);
  // Do not log response bodies or provider credentials.
  console.error("Bundled Durable smoke failed:", error instanceof Error ? error.name : "Unknown error");
  process.exit(1);
});
