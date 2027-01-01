import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { getSqlite, resetDatabaseClients } from "@/db/index.js";
import { migrateSpeech } from "@/db/migrate-speech.js";
import { speechSettings } from "@/db/repositories/speech-settings.repository.js";
import { encryptSecret } from "@/utils/crypto.js";
import multipart from "@fastify/multipart";
import { initializeSpeechInput, inputSettings, saveInputSettings, transcriptionTarget } from "@/db/repositories/speech-input.repository.js";
import Fastify from "fastify";
import speechRoutes from "@/routes/speech.js";
import { ttsProviderConfigsRepository } from "@/db/repositories/tts-provider-configs.repository.js";
import { ttsSynthesisJobsRepository } from "@/db/repositories/tts-synthesis-jobs.repository.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "tts",
  ".sqlite",
);
const artifactRoot = createTimestampedTestArtifactPath(
  "server",
  "tts-output",
);
const remoteSpeechResponse = Buffer.from("remote-speech-audio");

process.env.DATABASE_URL = `file:${testDbPath}`;

const { createTtsService } = await import("./index.js");

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  resetDatabaseClients();
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.mkdirSync(path.dirname(testDbPath), { recursive: true });
  fs.mkdirSync(path.dirname(artifactRoot), { recursive: true });
  initializeModelConfigDatabase();
  ttsProviderConfigsRepository.initialize();
  ttsSynthesisJobsRepository.initialize();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      headers: {
        get: (name: string) => (name === "content-type" ? "audio/mpeg" : null),
      },
      arrayBuffer: async () => remoteSpeechResponse,
    }),
  );
});

afterAll(() => {
  resetDatabaseClients();
  fs.rmSync(testDbPath, { force: true });
  fs.rmSync(`${testDbPath}-wal`, { force: true });
  fs.rmSync(`${testDbPath}-shm`, { force: true });
  fs.rmSync(path.dirname(artifactRoot), { recursive: true, force: true });
});

test("speech uses the selected OpenAI-compatible endpoint and voice", async () => {
  migrateSpeech();
  const service = createTtsService({ artifactRoot });
  service.updateProvider("api_provider", {
    api: { baseUrl: "https://api.openai.com/v1", apiKey: "test-openai-key", modelId: "gpt-4o-mini-tts" },
    config: { voice: "alloy", responseFormat: "mp3", speed: 1.1 },
  });
  const job = await service.synthesize({
    text: "你好，远程语音。",
  });

  assert.equal(job.status, "succeeded");
  assert.equal(job.providerId, "api_provider");
  assert.equal(job.mimeType, "audio/mpeg");
  assert.equal(job.voice, "alloy");
  assert.equal(job.requestConfig.responseFormat, "mp3");
  assert.equal(job.requestConfig.speed, 1.1);
  assert.match(String(job.outputPath), /\.mp3$/u);

  const fetchMock = vi.mocked(fetch);
  assert.equal(fetchMock.mock.calls.length, 1);
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  assert.equal(url, "https://api.openai.com/v1/audio/speech");
  assert.equal(init.method, "POST");
  assert.equal((init.headers as Record<string, string>).Authorization, "Bearer test-openai-key");
  assert.deepEqual(JSON.parse(String(init.body)), {
    model: "gpt-4o-mini-tts",
    input: "你好，远程语音。",
    voice: "alloy",
    response_format: "mp3",
    speed: 1.1,
  });
});

test("retired providers remain inert after reopening a legacy database", async () => {
  const db = getSqlite();
  db.exec(`
    CREATE TABLE micro_app_capability_bindings (micro_app_code TEXT, capability_code TEXT, provider_id TEXT, enabled INTEGER);
    INSERT INTO micro_app_capability_bindings VALUES ('tts','tts','gpt_sovits',1);
    INSERT INTO tts_provider_configs (id, provider_id, display_name, enabled, config_json)
      VALUES ('old-tts', 'gpt_sovits', 'Retired', 1, '{}');
    DROP TABLE IF EXISTS micro_app_provider_configs;
    CREATE TABLE micro_app_provider_configs (app TEXT PRIMARY KEY, kind TEXT, base_url TEXT,
      api_key_encrypted TEXT, model_id TEXT, updated_at TEXT);
    INSERT INTO micro_app_provider_configs VALUES ('tts','volcengine','https://example.invalid',NULL,'retired','');
  `);
  resetDatabaseClients();
  migrateSpeech();
  ttsProviderConfigsRepository.initialize();
  const service = createTtsService({ artifactRoot });
  const overview = await service.getOverview();
  assert.deepEqual(overview.providers.map(p => p.providerId), ["api_provider", "macos_builtin", "piper_local", "windows_builtin"]);
  assert.equal(overview.selectedProviderId, null);
  assert.equal(overview.api.baseUrl, "");
  await assert.rejects(service.synthesize({text: "test"}), /重新选择/);
  assert.equal(vi.mocked(fetch).mock.calls.length, 0);
});

test("imports encrypted credentials and a valid binding once, atomically saves settings", async () => {
  const db = getSqlite();
  db.exec(`
    CREATE TABLE IF NOT EXISTS micro_app_provider_configs (app TEXT PRIMARY KEY, kind TEXT, base_url TEXT,
      api_key_encrypted TEXT, model_id TEXT, updated_at TEXT);
    CREATE TABLE micro_app_capability_bindings (micro_app_code TEXT, capability_code TEXT, provider_id TEXT, enabled INTEGER);
    INSERT INTO micro_app_capability_bindings VALUES ('tts','tts','api_provider',1);
  `);
  db.prepare("INSERT INTO micro_app_provider_configs (app,kind,base_url,model_id,api_key_encrypted) VALUES ('tts','openai-compatible','https://old.invalid/v1','original',?)")
    .run(encryptSecret("legacy-key"));
  ttsProviderConfigsRepository.saveConfig("api_provider", { voice: "nova", speed: 1.25 });
  const original = testDbPath + ".source";
  resetDatabaseClients();
  fs.renameSync(testDbPath, original);
  fs.copyFileSync(original, testDbPath);
  fs.unlinkSync(original);
  migrateSpeech();
  const service = createTtsService({ artifactRoot });
  assert.equal(speechSettings.selected(), "api_provider");
  assert.equal(speechSettings.credentials().apiKey, "legacy-key");
  assert.equal(getSqlite().prepare("SELECT count(*) FROM micro_app_provider_configs WHERE app='tts'").pluck().get(), 0);
  getSqlite().exec("DROP TABLE micro_app_provider_configs; DROP TABLE micro_app_capability_bindings");
  assert.equal(JSON.stringify(service.getOverview()).includes("legacy-key"), false);
  const job = await service.synthesize({ text: "history" });
  assert.equal(job.voice, "nova");
  const next = { api: { baseUrl: "https://new.invalid", modelId: "new" }, config: { voice: "echo" } };
  getSqlite().exec("CREATE TRIGGER interrupt BEFORE UPDATE OF provider_id ON speech_settings BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  assert.throws(() => service.updateProvider("api_provider", next), /interrupted/);
  assert.equal(speechSettings.credentials().modelId, "original");
  assert.equal(speechSettings.credentials().apiKey, "legacy-key");
  assert.equal(ttsProviderConfigsRepository.getByProviderId("api_provider")?.config.voice, "nova");
  getSqlite().exec("DROP TRIGGER interrupt");
  service.updateProvider("api_provider", next);
  assert.ok(!speechSettings.credentials().apiKey);
  service.updateProvider("windows_builtin", { config: { defaultVoice: "voice" } });
  resetDatabaseClients();
  migrateSpeech();
  assert.equal(speechSettings.selected(), "windows_builtin");
  assert.equal(speechSettings.credentials().modelId, "new");
  const history = ttsSynthesisJobsRepository.getById(job.id);
  assert.deepEqual(fs.readFileSync(history!.outputPath!), remoteSpeechResponse);
});

test("a failed speech upgrade preserves the old key and retries atomically", () => {
  const db = getSqlite();
  db.exec(`CREATE TABLE micro_app_provider_configs (
    app TEXT PRIMARY KEY, kind TEXT, base_url TEXT, api_key_encrypted TEXT, model_id TEXT
  );
  CREATE TRIGGER interrupt BEFORE DELETE ON micro_app_provider_configs
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END;`);
  const key = encryptSecret("upgrade-key");
  db.prepare("INSERT INTO micro_app_provider_configs VALUES ('tts','openai-compatible','https://test.invalid',?,'model')").run(key);
  assert.throws(migrateSpeech, /interrupted/);
  assert.equal(db.prepare("SELECT api_key_encrypted FROM micro_app_provider_configs WHERE app='tts'").pluck().get(), key);
  db.exec("DROP TRIGGER interrupt");
  migrateSpeech();
  assert.equal(speechSettings.credentials().apiKey, "upgrade-key");
  assert.equal(speechSettings.selected(), null);
  assert.equal(db.prepare("SELECT count(*) FROM micro_app_provider_configs").pluck().get(), 0);
});

test("starting again leaves existing speech provider rows untouched", () => {
  const db = getSqlite();
  db.exec("CREATE TRIGGER detect_write BEFORE UPDATE ON tts_provider_configs BEGIN SELECT RAISE(ABORT, 'unexpected write'); END");
  ttsProviderConfigsRepository.initialize();
});

test("fresh settings require a choice and the client cannot override the selected provider", async () => {
  migrateSpeech();
  const app = Fastify();
  await app.register(speechRoutes, { ttsService: createTtsService({ artifactRoot }) });
  try {
    const url = "/speech/syntheses";
    for (const payload of [{text:"test"}, {text:"test",providerId:"api_provider"}]) {
      assert.equal((await app.inject({ method:"POST", url, payload })).statusCode, 400);
    }
    assert.equal(vi.mocked(fetch).mock.calls.length, 0);
    const saved = await app.inject({method:"PUT", url:"/speech/settings/api_provider",
      payload:{api:{baseUrl:"https://example.invalid",modelId:"test",apiKey:"secret-token"},config:{voice:"nova"}}});
    assert.equal(saved.statusCode, 200, saved.body);
    assert.ok(!saved.body.includes("secret-token"));
    assert.equal((await app.inject({method:"POST",url,payload:{text:"hello"}})).statusCode,200);
  } finally {
    await app.close();
  }
});

test.skipIf(process.platform === "win32")("Piper binding survives import and passes text and speaker to a local process only", async () => {
  const modelPath = path.join(artifactRoot, "voice.onnx");
  const resources = fs.mkdtempSync(path.join(artifactRoot, "resources-"));
  const command = path.join(resources, "speech", "piper", "piper.exe");
  fs.mkdirSync(path.dirname(command), { recursive: true });
  fs.mkdirSync(path.join(resources, "node-runtime"));
  fs.writeFileSync(modelPath, "fixture");
  fs.writeFileSync(modelPath + ".json", JSON.stringify({ phoneme_type: "espeak" }));
  fs.writeFileSync(command, [
    "#!/bin/sh",
    'test "$1" = --model && test -f "$2" && test "$3" = --output_file || exit 1',
    'test "$5" = --speaker && test "$6" = 7 || exit 2',
    'cat > "$4"',
  ].join("\n"), { mode: 0o755 });
  const originalExecPath = process.execPath;
  vi.stubEnv("UIC_TTS_PIPER_EXECUTABLE", "");
  process.execPath = path.join(resources, "node-runtime", "node.exe");
  try {
    getSqlite().exec(`
      CREATE TABLE micro_app_capability_bindings (micro_app_code TEXT, capability_code TEXT, provider_id TEXT, enabled INTEGER);
      INSERT INTO micro_app_capability_bindings VALUES ('tts','tts','piper_local',1);
    `);
    const config = { modelPath, speaker: "7" };
    ttsProviderConfigsRepository.saveConfig("piper_local", config);
    migrateSpeech();
    assert.equal(speechSettings.selected(), "piper_local");
    const service = createTtsService({ artifactRoot });
    assert.throws(() => service.updateProvider("piper_local", { config: { modelPath: modelPath + ".missing" } }));
    const job = await service.synthesize({ text: "本地朗读" });
    assert.equal(job.status, "succeeded", job.errorMessage ?? "");
    assert.equal(fs.readFileSync(job.outputPath!, "utf8").trim(), "本地朗读");
    assert.equal(vi.mocked(fetch).mock.calls.length, 0);
    fs.unlinkSync(command);
    const missing = await service.synthesize({ text: "missing runtime" });
    assert.equal(missing.status, "failed");
    assert.match(missing.errorMessage ?? "", /piper\.exe/);
  } finally {
    process.execPath = originalExecPath;
    vi.unstubAllEnvs();
  }
});

test("preview uses drafts without persisting them, leaking keys or creating chat jobs", async () => {
  migrateSpeech();
  const service = createTtsService({ artifactRoot });
  const app = Fastify();
  await app.register(speechRoutes, { ttsService: service });
  const api = { baseUrl: "https://saved.invalid", modelId: "speech", apiKey: "saved-secret" };
  service.updateProvider("api_provider", { api, config: { voice: "nova" } });
  const before = service.getOverview();
  const preview = (baseUrl: string) => app.inject({
    method: "POST", url: "/speech/preview/api_provider",
    payload: { api: { baseUrl, modelId: "draft" }, config: { voice: "alloy" } },
  });
  try {
    assert.equal(vi.mocked(fetch).mock.calls.length, 0);
    const response = await preview(api.baseUrl);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.audio, remoteSpeechResponse.toString("base64"));
    const request = vi.mocked(fetch).mock.calls[0][1]!;
    assert.equal((request.headers as Record<string,string>).Authorization, "Bearer saved-secret");
    assert.equal(JSON.parse(String(request.body)).voice, "alloy");
    vi.mocked(fetch).mockResolvedValueOnce(new Response("unauthorized", {status: 401}));
    const denied = await preview("https://new.invalid");
    assert.equal(denied.statusCode, 400);
    assert.match(denied.body, /401/);
    assert.equal(new Headers(vi.mocked(fetch).mock.calls[1][1]?.headers).has("authorization"), false);
    assert.deepEqual(service.getOverview(), before);
    assert.equal(getSqlite().prepare("SELECT count(*) FROM tts_synthesis_jobs").pluck().get(), 0);
    assert.equal(fs.readdirSync(artifactRoot).some(n => n.startsWith("preview-")), false);
  } finally {
    await app.close();
  }
});

test.runIf(process.platform === "darwin" && process.env.MIRA_SPEECH_SMOKE === "1")("Mac installed voices synthesize preview and chat WAV after restart", async () => {
  migrateSpeech();
  const service = createTtsService({ artifactRoot });
  const voices = await service.listVoices("macos_builtin");
  for (const [name, text] of [["Tingting", "你好，欢迎使用语音朗读。"], ["Samantha", "Hello, welcome to Mira."]]) {
    assert.ok(voices.some(item => item.id === name));
    const draft = { config: { defaultVoice: name, rate: 1 } };
    const preview = await service.preview("macos_builtin", draft, new AbortController().signal);
    assert.equal(Buffer.from(preview.audio, "base64").subarray(0, 4).toString(), "RIFF");
    service.updateProvider("macos_builtin", draft);
    resetDatabaseClients();
    migrateSpeech();
    const job = await service.synthesize({ text });
    assert.equal(job.status, "succeeded", job.errorMessage ?? "");
    assert.equal(job.voice, name);
    const wav = fs.readFileSync(job.outputPath!);
    assert.ok(wav.length > 10000 && wav.subarray(1000).some(v => v > 0));
    console.log(name, "WAV bytes", wav.length);
  }
  await assert.rejects(service.preview("macos_builtin", {config:{defaultVoice:"uninstalled-voice"}}, new AbortController().signal), /未安装/);
  assert.equal(vi.mocked(fetch).mock.calls.length, 0);
}, 120000);

test("dictation pins its destination and sends a single independent WebM request", async () => {
  initializeSpeechInput();
  migrateSpeech();
  const app = Fastify();
  await app.register(multipart);
  await app.register(speechRoutes, { ttsService: createTtsService({ artifactRoot }) });
  try {
    const settings = { baseUrl: "https://voice.invalid/v1/", modelId: "stt", language: "zh", deviceId: "private" };
    const save = (payload: object) => app.inject({ method: "PUT", url: "/speech/input", payload });
    assert.equal((await save({ ...settings, baseUrl: "file:///tmp" })).statusCode, 400);
    const result = await save({ ...settings, apiKey: "input-secret" });
    assert.equal(result.statusCode, 200, result.body);
    assert.ok(!result.body.includes("input-secret"));
    assert.ok(!JSON.stringify(getSqlite().prepare("SELECT * FROM speech_input").get()).includes("input-secret"));
    const send = (revision: number) => app.inject({
      method: "POST", url: "/speech/transcriptions?revision=" + revision,
      headers: { "content-type": "multipart/form-data; boundary=test" },
      payload: '--test\r\nContent-Disposition: form-data; name="file"; filename="a.webm"\r\nContent-Type: audio/webm\r\n\r\nsound\r\n--test--\r\n',
    });
    const remote = vi.mocked(fetch);
    remote.mockResolvedValueOnce(Response.json({ text: "你好" }));
    const response = await send(result.json().data.revision);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.text, "你好");
    assert.equal(remote.mock.calls.length, 1);
    const [url, init] = remote.mock.calls[0]!;
    assert.equal(url, "https://voice.invalid/v1/audio/transcriptions");
    assert.equal(init?.redirect, "error");
    assert.deepEqual(init?.headers, { Authorization: "Bearer input-secret" });
    const form = init?.body as FormData;
    assert.equal(form.get("language"), "zh");
    assert.equal(form.get("model"), "stt");
    assert.equal(await (form.get("file") as Blob).text(), "sound");
    assert.equal(form.has("deviceId"), false);
    const next = (await save({ ...settings, baseUrl: "https://other.invalid", language: "" })).json().data;
    assert.equal(next.hasApiKey, false);
    assert.equal((await send(result.json().data.revision)).statusCode, 400);
    assert.equal(remote.mock.calls.length, 1);
    remote.mockResolvedValueOnce(new Response("private", { status: 401 }));
    const failed = await send(next.revision);
    assert.equal(failed.statusCode, 400);
    assert.ok(!failed.body.includes("private"));
    assert.deepEqual(remote.mock.calls[1]?.[1]?.headers, {});
    remote.mockRejectedValueOnce(new TypeError("offline"));
    assert.equal((await send(next.revision)).statusCode, 400);
    assert.equal(remote.mock.calls.length, 3);
  } finally {
    await app.close();
  }
});

test("local dictation preserves API credentials but never resolves them as a local target", () => {
  const db = getSqlite();
  db.exec(`CREATE TABLE speech_input (id INTEGER PRIMARY KEY, revision INTEGER, baseUrl TEXT,
    modelId TEXT, deviceId TEXT, language TEXT, encrypted TEXT)`);
  db.prepare("INSERT INTO speech_input VALUES (1, 7, 'https://test.invalid', 'model', '', 'en', ?)").run(encryptSecret("key"));
  initializeSpeechInput();
  assert.equal(inputSettings().engine, "api");
  const local = saveInputSettings({ ...inputSettings(), engine: "macos", localLanguage: "zh_CN" });
  assert.equal(transcriptionTarget(7), undefined);
  assert.deepEqual(transcriptionTarget(local.revision), { engine: "macos", language: "zh_CN" });
  resetDatabaseClients();
  initializeSpeechInput();
  assert.deepEqual(inputSettings(), local);
  const api = saveInputSettings({ ...local, engine: "api" });
  assert.equal(transcriptionTarget(local.revision), undefined);
  assert.deepEqual(transcriptionTarget(api.revision), {
    engine: "api", baseUrl: "https://test.invalid", apiKey: "key", modelId: "model", language: "en",
  });
  assert.equal(vi.mocked(fetch).mock.calls.length, 0);
});
