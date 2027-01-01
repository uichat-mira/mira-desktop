import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { createLocalLoginAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { resetDatabaseClients } from "@/db";
import { userRepository } from "@/db/repositories";
import { threadService } from "@/services/thread.service";
import threadRoute from "@/routes/thread/index.js";
import { sendRouteError } from "@/utils/route-errors";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";

const originalDb = process.env.DATABASE_URL;
const previousState = process.env.MIRA_SKILL_FLOW_STATE_ROOT;
let root: string;
let app: FastifyInstance;
beforeEach(async () => {
  root = createTimestampedTestArtifactPath("skill-reports", "contract");
  fs.mkdirSync(root, { recursive: true });
  process.env.DATABASE_URL = "file:" + path.join(root, "test.sqlite");
  process.env.MIRA_SKILL_FLOW_STATE_ROOT = root;
  resetDatabaseClients();
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeRoleDatabase();
  initializeThreadDatabase();
  app = Fastify();
  app.setErrorHandler(sendRouteError);
  await app.register(threadRoute);
});
afterEach(async () => {
  await app?.close();
  resetDatabaseClients();
  if (originalDb === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = originalDb;
  if (previousState === undefined) delete process.env.MIRA_SKILL_FLOW_STATE_ROOT;
  else process.env.MIRA_SKILL_FLOW_STATE_ROOT = previousState;
  fs.rmSync(root, { recursive: true, force: true });
});
const account = () => {
  const user = userRepository.create({ username: crypto.randomUUID(), passwordHash: "x", role: "user", isActive: true });
  const token = createLocalLoginAccessToken({ id: user.id, username: user.username, role: user.role });
  const thread = threadService.createThread({ userId: user.id, title: "Report history" });
  return { userId: user.id, threadId: thread.id, token };
};

function seed() {
  const owner = account();
  const other = account();
  const second = threadService.createThread({ userId: owner.userId, title: "Another conversation" });
  const reports = path.join(root, "reports");
  fs.mkdirSync(reports);
  const ids = ["with-manifest", "state-only", "marker-only"];
  const { threadId, userId } = owner;
  const digest = createHash("sha256").update(userId + ":" + threadId).digest("hex");
  fs.writeFileSync(path.join(root, digest + ".json"), JSON.stringify({ sessionId: ids[1], threadId, userId }));
  fs.writeFileSync(path.join(reports, ids[0] + ".json"), JSON.stringify({
    sessionId: ids[0], threadId, userId, title: "History", createdAt: "2026-01-01T00:00:00Z",
  }));
  for (const id of ids) {
    fs.writeFileSync(path.join(reports, id + ".html"), "<p>" + id + "</p>");
    fs.writeFileSync(path.join(reports, id + ".pdf"), Buffer.from("%PDF-1.7\n" + id + "\n%%EOF"));
  }
  const content = "<!--mira-skill-report:marker-only:pdf-->";
  threadService.createMessage(threadId, userId, { role: "assistant", content, parts: [{ type: "text", text: content }] });
  return { owner, other, secondId: second.id, ids };
}

test("only the original user and thread can preview or download persisted skill reports", async () => {
  const { owner, other, secondId, ids } = seed();
  for (const id of ids) {
    for (const kind of ["html", "pdf"]) {
      const read = (thread: string, token: string) => app.inject({
        url: "/threads/" + thread + "/skill-reports/" + id + "/" + kind,
        headers: { authorization: "Bearer " + token },
      });
      expect((await read(owner.threadId, other.token)).statusCode).toBe(404);
      expect((await read(other.threadId, other.token)).statusCode).toBe(404);
      expect((await read(secondId, owner.token)).statusCode).toBe(404);
      const response = await read(owner.threadId, owner.token);
      expect(response.statusCode).toBe(200);
      expect(response.rawPayload).toEqual(fs.readFileSync(path.join(root, "reports", id + "." + kind)));
      if (kind === "pdf") expect(response.headers["content-disposition"]).toContain("attachment");
      else expect(response.headers["content-type"]).toContain("text/html");
    }
  }
});

test("user text cannot claim a report and assistant markers cannot override an existing owner", async () => {
  const { other, ids } = seed();
  const { threadId, userId, token } = other;
  for (const [role, id] of [["user", ids[2]], ["assistant", ids[0]]] as const) {
    const content = "<!--mira-skill-report:" + id + ":pdf-->";
    threadService.createMessage(threadId, userId, { role, content, parts: [{ type: "text", text: content }] });
    const response = await app.inject({
      url: "/threads/" + threadId + "/skill-reports/" + id + "/html",
      headers: { authorization: "Bearer " + token },
    });
    expect(response.statusCode).toBe(404);
  }
});
