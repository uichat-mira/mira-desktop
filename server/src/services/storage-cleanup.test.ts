import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getSqlite, resetDatabaseClients } from "@/db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { chatMediaRepository } from "@/db/repositories/chat-media.repository.js";
import { getTestArtifactDir } from "@/test-support/artifacts.js";
import * as files from "./storage-files.js";
import { registerStorageOwner } from "./storage-expiry.js";
import { executeStorage, previewStorage } from "./storage-cleanup.js";

const sandbox = vi.hoisted(() => ({ attachments: "" }));
vi.mock("./attachment-storage.service.js", async importOriginal => ({
  ...await importOriginal<typeof import("./attachment-storage.service.js")>(),
  get attachmentStorageRoot() { return sandbox.attachments; },
}));

let dir: string;
let roots: ReturnType<typeof files.storageRoots>;
const day = 86_400_000;
const select = (days: 30 | 90 | 180 | 0 = 0) =>
  previewStorage(1, { categories: ["history"], olderThanDays: days });
const exists = (id: string) => Boolean(getSqlite().prepare("SELECT 1 FROM threads WHERE id=?").get(id));
const pending = () => getSqlite().prepare("SELECT count(*) FROM storage_pending_files").pluck().get();

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "file::memory:");
  resetDatabaseClients();
  const db = getSqlite();
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY);
    CREATE TABLE roles(id TEXT PRIMARY KEY);
    CREATE TABLE knowledge_bases(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES (1),(2);`);
  initializeThreadDatabase();
  chatMediaRepository.initialize();
  dir = fs.mkdtempSync(path.join(getTestArtifactDir("storage"), "cleanup-"));
  sandbox.attachments = path.join(dir, "attachments");
  roots = {
    attachment: sandbox.attachments, private: path.join(dir, "private"), log: path.join(dir, "logs"),
    image: path.join(dir, "images"), audio: path.join(dir, "audio"),
  };
  for (const root of Object.values(roots)) fs.mkdirSync(root!);
  vi.spyOn(files, "storageRoots").mockReturnValue(roots);
  vi.spyOn(files, "logFiles").mockReturnValue([path.join(roots.log, "server.log"), path.join(roots.log, "error.log")]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetDatabaseClients();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function thread(id: string, userId = 1, age = 100, status = "active") {
  getSqlite().prepare("INSERT INTO threads(id,user_id,updated_at,status) VALUES (?,?,?,?)")
    .run(id, userId, new Date(Date.now() - age * day).toISOString(), status);
}
function message(id: string, threadId: string, parts: unknown[] = []) {
  getSqlite().prepare("INSERT INTO messages(id,thread_id,role,content,parts_json) VALUES (?,?,'user','private text',?)")
    .run(id, threadId, JSON.stringify(parts));
}
function privateFile(id: string) {
  const root = files.privateDirectory(roots, 1, id);
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "report");
  fs.writeFileSync(file, "abc");
  return file;
}
async function upload(owner: number) {
  const name = randomUUID() + ".txt";
  const file = path.join(roots.attachment, name);
  fs.writeFileSync(file, "12345");
  await registerStorageOwner(owner, "attachment", name);
  return { file, part: { type: "file", data: "/attachments/" + name } };
}
function media(id: string) {
  const file = path.join(roots.image!, "picture.png");
  fs.writeFileSync(file, "image");
  message("msg", id);
  getSqlite().prepare("UPDATE messages SET metadata=? WHERE id='msg'")
    .run(JSON.stringify({ media: { image: { mediaId: "img" } }, keep: true }));
  chatMediaRepository.create({ id: "img", threadId: id, messageId: "msg", taskId: "job",
    mediaType: "image", absolutePath: file, mimeType: "image/png" });
  return file;
}

test("read-only age selection uses the last update, excludes the boundary, and cannot cross accounts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  thread("old", 1, 181);
  thread("medium", 1, 90);
  thread("recent", 1, 30);
  thread("archived", 1, 210, "archived");
  thread("foreign", 2);
  message("first", "old");
  const file = privateFile("old");
  const db = getSqlite();
  db.pragma("query_only=ON");
  expect((await select(30)).selectedCount).toBe(2);
  expect((await select(90)).selectedCount).toBe(1);
  const view = await select(180);
  expect(view.categories.archived.count).toBe(1);
  expect(view.estimatedBytes).toBe(3);
  expect(JSON.stringify(view)).not.toContain(dir);
  expect(JSON.stringify(view)).not.toContain("private text");
  expect(fs.readFileSync(file, "utf8")).toBe("abc");
  db.pragma("query_only=OFF");
  const result = await executeStorage(1, view.token);
  expect(result).toMatchObject({ cleaned: 1, skipped: 0, failed: 0, deletedThreads: 1, deletedMessages: 1, releasedBytes: 3 });
  expect(fs.existsSync(path.dirname(file))).toBe(false);
  expect(exists("old")).toBe(false);
  for (const id of ["medium", "recent", "archived", "foreign"]) expect(exists(id)).toBe(true);
});

test("large history previews return only a bounded aggregate", async () => {
  const db = getSqlite();
  const add = db.prepare("INSERT INTO threads(id,user_id,updated_at) VALUES (?,1,'2022-01-01 00:00:00')");
  const append = db.prepare("INSERT INTO messages(id,thread_id,role,content) VALUES (?,?,'assistant',?)");
  const body = "private".repeat(128);
  db.transaction(() => {
    for (let i = 0; i < 1000; i++) {
      const id = "sample-" + i;
      add.run(id);
      for (let j = 0; j < 10; j++) append.run(id + "-" + j, id, body);
    }
  })();
  const view = await select(30);
  expect(view.selectedCount).toBe(1000);
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(1024);
  expect(db.prepare("SELECT count(*) FROM messages").pluck().get()).toBe(10000);
});

test("deduplicates media and preserves shared, unknown and foreign uploads", async () => {
  thread("mine");
  thread("other", 2);
  const mine = await upload(1);
  const shared = await upload(1);
  const foreign = await upload(2);
  const legacy = path.join(roots.attachment, "legacy.txt");
  fs.writeFileSync(legacy, "keep");
  message("a", "mine", [mine.part, mine.part, shared.part, foreign.part, {type:"file",data:"/attachments/legacy.txt"}]);
  message("b", "other", [shared.part]);
  const img = media("mine");
  const view = await previewStorage(1, { categories: ["history", "media"], olderThanDays: 0 });
  expect(view.selectedCount).toBe(1);
  expect(view.estimatedBytes).toBe(10);
  expect((await executeStorage(1, view.token)).releasedBytes).toBe(10);
  expect(fs.existsSync(mine.file) || fs.existsSync(img)).toBe(false);
  for (const file of [shared.file, foreign.file, legacy]) expect(fs.existsSync(file)).toBe(true);
  expect(pending()).toBe(0);
});

test("media only detaches the matching field and preserves the conversation", async () => {
  thread("keep");
  const file = media("keep");
  const view = await previewStorage(1, { categories: ["media"], olderThanDays: 30 });
  expect(await executeStorage(1, view.token)).toMatchObject({cleaned:1, deletedThreads:0, releasedBytes:5});
  expect(exists("keep")).toBe(true);
  expect(fs.existsSync(file)).toBe(false);
  const metadata = getSqlite().prepare("SELECT metadata FROM messages WHERE id='msg'").pluck().get();
  expect(JSON.parse(String(metadata))).toEqual({ media: {}, keep: true });
});

test("a new message, new run or new private file cancels the corresponding candidate", async () => {
  for (const id of ["changed", "busy", "added", "old"]) thread(id);
  const view = await select();
  thread("new");
  message("late", "changed");
  privateFile("added");
  getSqlite().exec("INSERT INTO agent_runs(id,thread_id,user_id,status,goal_json,trace_id) VALUES ('r','busy',1,'waiting_approval','{}','trace')");
  const result = await executeStorage(1, view.token);
  expect(result).toMatchObject({ deletedThreads: 1, skipped: 3 });
  for (const id of ["changed","busy","added","new"]) expect(exists(id)).toBe(true);
  expect(exists("old")).toBe(false);
});

test("in-place edits and alternate spellings of shared paths cannot erase data", async () => {
  thread("mine");
  thread("theirs", 2);
  const shared = await upload(1);
  message("a", "mine", [shared.part]);
  message("b", "theirs", [{type:"image",image:"/attachments/" + path.basename(shared.file).toUpperCase()}]);
  const view = await select();
  expect(view.estimatedBytes).toBe(0);
  getSqlite().exec("UPDATE messages SET content='edited text!' WHERE id='a'");
  await expect(executeStorage(1, view.token)).rejects.toMatchObject({statusCode:409});
  expect(exists("mine")).toBe(true);
  const file = media("mine");
  chatMediaRepository.create({ id: "alias", threadId: "theirs", messageId: "b", taskId: "x",
    mediaType: "image", absolutePath: path.join(roots.image!, "PICTURE.PNG"), mimeType: "image/png" });
  expect((await select()).selectedCount).toBe(0);
  expect(fs.existsSync(file)).toBe(true);
});

test("links or user workspace overlap cannot be cleared by deleting history", async () => {
  thread("linked");
  thread("workspace");
  const parent = path.dirname(privateFile("linked"));
  const source = privateFile("workspace");
  fs.linkSync(source, path.join(parent, "external"));
  getSqlite().prepare("INSERT INTO chat_workspaces(id,user_id,name,root_path) VALUES ('w',1,'kept',?)").run(path.dirname(source));
  const view = await select();
  expect(view.protectedCount).toBe(2);
  expect(view.selectedCount).toBe(0);
  await expect(executeStorage(1, view.token)).rejects.toMatchObject({ statusCode: 409 });
  expect(fs.existsSync(source)).toBe(true);
});

test("a database failure rolls back the thread and leaves its files untouched", async () => {
  thread("a");
  thread("b");
  const file = privateFile("a");
  getSqlite().exec("CREATE TRIGGER refuse BEFORE DELETE ON threads WHEN old.id='a' BEGIN SELECT RAISE(ABORT,'busy'); END");
  const result = await executeStorage(1, (await select()).token);
  expect(result).toMatchObject({ deletedThreads: 1, failed: 1 });
  expect(fs.existsSync(file)).toBe(true);
  expect(exists("a")).toBe(true);
  getSqlite().exec("DROP TRIGGER refuse");
  thread("new");
  const retry = await previewStorage(1, { retryToken: result.retryToken! });
  expect(retry.selectedCount).toBe(1);
  expect((await executeStorage(1, retry.token)).deletedThreads).toBe(1);
  expect(exists("new")).toBe(true);
});

test("an interrupted file removal retries only its original manifest", async () => {
  thread("a");
  const file = privateFile("a");
  const remove = vi.spyOn(fs, "unlinkSync").mockImplementationOnce(() => { throw new Error("busy"); });
  const result = await executeStorage(1, (await select()).token);
  remove.mockRestore();
  expect(result).toMatchObject({ deletedThreads: 1, failed: 1, releasedBytes: 0 });
  expect(pending()).toBe(1);
  expect((await select(180)).selectedCount).toBe(0);
  expect((await previewStorage(1, { retryToken: result.retryToken! })).selectedCount).toBe(1);
  thread("new");
  const retry = await previewStorage(1, { retryToken: result.retryToken! });
  expect(retry.selectedCount).toBe(1);
  expect((await executeStorage(1, retry.token))).toMatchObject({ deletedThreads: 0, cleaned: 1, releasedBytes: 3 });
  expect(fs.existsSync(file)).toBe(false);
  expect(exists("new")).toBe(true);
  expect(pending()).toBe(0);
});

test("a replaced file is never removed on a retry", async () => {
  thread("a");
  const file = privateFile("a");
  const remove = vi.spyOn(fs, "unlinkSync").mockImplementationOnce(() => { throw new Error("busy"); });
  const result = await executeStorage(1, (await select()).token);
  remove.mockRestore();
  fs.writeFileSync(file, "different bytes");
  const retry = await previewStorage(1, { retryToken: result.retryToken! });
  expect(retry.selectedCount).toBe(0);
  expect(fs.readFileSync(file, "utf8")).toBe("different bytes");
});

test("unreadable references protect uploads without blocking unrelated cleanup", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  thread("other", 2);
  message("malformed", "other", [{ type: "file", data: "/attachments/%ZZ" }]);
  const file = await upload(1);
  const server = path.join(roots.log, "server.log");
  fs.writeFileSync(server, "clean");
  vi.setSystemTime(Date.now() + 8 * day);
  const view = await previewStorage(1, { categories: ["temporary", "logs"], olderThanDays: 0 });
  expect(view.categories.temporary.count).toBe(0);
  expect(await executeStorage(1, view.token)).toMatchObject({ cleaned: 1, releasedBytes: 5 });
  expect(fs.existsSync(file.file)).toBe(true);
  expect(fs.statSync(server).size).toBe(0);
});

test("short-lived account confirmation cannot be used for a new upload or unrelated logs", async () => {
  vi.useFakeTimers({toFake:["Date"]});
  const file = await upload(1);
  const server = path.join(roots.log, "server.log");
  fs.writeFileSync(server, "keep");
  vi.setSystemTime(Date.now() + 8 * day);
  const view = await previewStorage(1, { categories: ["temporary", "expired"], olderThanDays: 30 });
  expect(view.estimatedBytes).toBe(5);
  await expect(executeStorage(2, view.token)).rejects.toMatchObject({statusCode:409});
  thread("new");
  message("ref", "new", [file.part]);
  await expect(executeStorage(1, view.token)).rejects.toMatchObject({statusCode:409});
  expect(fs.existsSync(file.file)).toBe(true);
  const logs = await previewStorage(1, { categories:["logs"], olderThanDays:30 });
  vi.setSystemTime(Date.now() + 6 * 60_000);
  await expect(executeStorage(1, logs.token)).rejects.toMatchObject({statusCode:409});
  expect(fs.statSync(server).size).toBe(4);
  const clear = await previewStorage(1, { categories:["logs"], olderThanDays:30 });
  expect(await executeStorage(1, clear.token)).toMatchObject({deletedThreads:0,releasedBytes:4});
  expect(fs.statSync(server).size).toBe(0);
  await expect(executeStorage(1, clear.token)).rejects.toMatchObject({statusCode:409});
});
