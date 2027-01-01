import fs from "node:fs";
import fsPromises from "node:fs/promises";
import path from "node:path";
import Fastify from "fastify";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts.js";

const sandbox = fs.mkdtempSync(path.join(getTestArtifactDir("storage-expiry"), "case-"));
const uploads = path.join(sandbox, "uploads");
const audio = path.join(sandbox, "audio");
const week = 7 * 86400_000;
fs.mkdirSync(audio);
vi.stubEnv("DATABASE_URL", "file:" + path.join(sandbox, "test.sqlite"));
vi.stubEnv("UI_CHAT_ATTACHMENTS_DIR", uploads);
vi.stubEnv("UI_CHAT_LOG_DIR", path.join(sandbox, "logs"));

const { getSqlite, resetDatabaseClients } = await import("@/db/index.js");
const { initializeThreadDatabase } = await import("@/db/thread.db.js");
const { ttsSynthesisJobsRepository: jobs } = await import("@/db/repositories/tts-synthesis-jobs.repository.js");
const { chatMediaRepository } = await import("@/db/repositories/chat-media.repository.js");
const { attachmentStorageService } = await import("./attachment-storage.service.js");
const { chatMediaService } = await import("./chat-media.service.js");
const {
  forgetStorageOwner, listAttachmentOwners, listExpiredFiles, registerStorageOwner, storageOwnerMatches,
} = await import("./storage-expiry.js");

resetDatabaseClients();
const db = getSqlite();
if (attachmentStorageService.root !== uploads || db.name !== path.join(sandbox, "test.sqlite")) {
  throw new Error("Expected isolated storage roots");
}
chatMediaService.configureRoots({ ttsRoot: audio, imageGenerationRoot: path.join(sandbox, "images") });
db.exec("CREATE TABLE users(id INTEGER PRIMARY KEY); INSERT INTO users VALUES(11),(22)");
initializeThreadDatabase();
jobs.initialize();
chatMediaRepository.initialize();

beforeEach(() => {
  db.exec("DELETE FROM storage_file_owners; DELETE FROM tts_synthesis_jobs; DELETE FROM chat_media");
});
afterAll(() => {
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(sandbox, { recursive: true, force: true });
});

async function upload(userId?: number, originalName = "chat.txt") {
  const { fileName } = await attachmentStorageService.save({
    buffer: Buffer.from("isolated"), mimeType: "text/plain", originalName,
  });
  if (userId) await registerStorageOwner(userId, "attachment", fileName);
  return fileName;
}
const expired = (now = Date.now() + 2 * week, refs = new Map<string, Set<string>>()) =>
  listExpiredFiles(11, now, name => refs.has(name));

it("keeps legacy databases read-only even when owner receipts are unavailable", async () => {
  db.exec("SAVEPOINT legacy; DROP TABLE storage_file_owners");
  try {
    expect(listAttachmentOwners().size).toBe(0);
    expect(await expired()).toEqual([]);
    forgetStorageOwner(11, "attachment", "legacy.txt");
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='storage_file_owners'").get()).toBeUndefined();
  } finally {
    db.exec("ROLLBACK TO legacy; RELEASE legacy");
  }
});

it("offers only week-old owned uploads with no references from any account", async () => {
  await upload();
  await upload(22);
  const name = await upload(11, ".自定义");
  const active = await upload(11, "notes.12345678901234");
  const shared = await upload(11);
  const refs = new Map([[active, new Set(["active"])], [shared, new Set(["another-user"])]]);
  const created = db.prepare("SELECT created_at FROM storage_file_owners WHERE file_name=?").pluck().get(name);
  const deadline = Date.parse(String(created)) + week;
  const changes = db.prepare("SELECT total_changes()").pluck();
  const before = changes.get();
  expect(await expired(deadline - 1, refs)).toEqual([]);
  expect(await expired(deadline, refs)).toEqual([
    { category: "temporary", root: uploads, path: path.join(uploads, name) },
  ]);
  expect(changes.get()).toBe(before);
  expect(await storageOwnerMatches(22, "attachment", name)).toBe(false);
  expect(await storageOwnerMatches(11, "attachment", name)).toBe(true);
  forgetStorageOwner(22, "attachment", name);
  expect(listAttachmentOwners().get(name)).toBe(11);
  forgetStorageOwner(11, "attachment", name);
  expect(listAttachmentOwners().has(name)).toBe(false);
});

it("never transfers ownership to replacements, linked files or paths outside the upload root", async () => {
  const name = await upload(11);
  const file = path.join(uploads, name);
  fs.linkSync(file, path.join(sandbox, "second"));
  expect(await expired()).toEqual([]);
  fs.unlinkSync(file);
  expect(await expired()).toEqual([]);
  fs.writeFileSync(file, "replacement content");
  expect(await storageOwnerMatches(11, "attachment", name)).toBe(false);
  expect(await expired()).toEqual([]);
  await expect(registerStorageOwner(11, "attachment", name + "/../file")).rejects.toThrow();
});

function createVoice() {
  const job = jobs.create({ providerId: "api_provider", status: "queued", text: "test" });
  const fileName = job.id + ".wav";
  const outputPath = path.join(audio, fileName);
  fs.writeFileSync(outputPath, "audio");
  jobs.markRunning(job.id, outputPath);
  return { id: job.id, fileName, outputPath };
}

it("captures partial files from real synthesis failures and preserves the original error", async () => {
  const { default: speechRoutes } = await import("@/routes/speech.js");
  const { createTtsService } = await import("@/speech/index.js");
  const { initializeModelConfigDatabase } = await import("@/db/model-config.db.js");
  const { ttsProviderConfigsRepository } = await import("@/db/repositories/tts-provider-configs.repository.js");
  const { migrateSpeech } = await import("@/db/migrate-speech.js");
  initializeModelConfigDatabase();
  ttsProviderConfigsRepository.initialize();
  migrateSpeech();
  const ttsService = createTtsService({ artifactRoot: audio });
  ttsService.updateProvider("api_provider", {
    api: { baseUrl: "https://example.invalid", apiKey: "fixture", modelId: "test" },
    config: { voice: "alloy", responseFormat: "mp3" },
  });
  const app = Fastify();
  app.addHook("preHandler", async request => {
    request.authUser = { id: 11, username: "test", role: "user" };
  });
  vi.stubGlobal("fetch", async () => new Response("audio", { headers: { "content-type": "audio/mpeg" } }));
  let interrupted = "";
  const writes = vi.spyOn(fsPromises, "writeFile").mockImplementation(async (file) => {
    if (typeof file !== "string" || path.dirname(file) !== audio) throw new Error("Unexpected write");
    fs.writeFileSync(file, "partial");
    interrupted = file;
    throw new Error("write interrupted");
  });
  try {
    await app.register(speechRoutes, { ttsService });
    const request = () => app.inject({ method: "POST", url: "/speech/syntheses", payload: { text: "test" } });
    const response = await request();
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("write interrupted");
    expect(await expired(Date.now())).toEqual([]);
    expect(await expired()).toEqual([{ category: "expired", root: audio, path: interrupted }]);

    db.exec("SAVEPOINT legacy; DROP TABLE storage_file_owners");
    try {
      const missingReceipt = await request();
      expect(missingReceipt.statusCode).toBe(400);
      expect(missingReceipt.body).toContain("write interrupted");
    } finally {
      db.exec("ROLLBACK TO legacy; RELEASE legacy");
    }
  } finally {
    writes.mockRestore();
    vi.unstubAllGlobals();
    await app.close();
  }
});

it("protects successful, active, referenced, recent, foreign and mismatched voice files", async () => {
  for (const reason of ["active", "success", "path", "task", "recent", "foreign", "mismatch", "missing"]) {
    const voice = createVoice();
    if (reason === "missing") fs.unlinkSync(voice.outputPath);
    await registerStorageOwner(reason === "foreign" ? 22 : 11, "tts", voice.fileName);
    if (reason === "active") continue;
    if (reason === "success") {
      jobs.markSucceeded(voice.id, { outputPath: voice.outputPath, mimeType: "audio/wav" });
      continue;
    }
    jobs.markFailed(voice.id, "interrupted");
    if (reason === "task" || reason === "path") {
      chatMediaRepository.create({
        id: voice.id, threadId: "another-user", messageId: "message", mediaType: "audio", mimeType: "audio/wav",
        taskId: reason === "task" ? voice.id : "shared",
        absolutePath: reason === "path" ? voice.outputPath : path.join(audio, "other.wav"),
      });
    }
    if (reason === "mismatch") {
      db.prepare("UPDATE tts_synthesis_jobs SET output_path='different' WHERE id=?").run(voice.id);
    }
    if (reason === "recent") {
      db.prepare("UPDATE tts_synthesis_jobs SET completed_at=? WHERE id=?")
        .run(new Date(Date.now() + 2 * week).toISOString(), voice.id);
    }
  }
  expect(await expired()).toEqual([]);
});
