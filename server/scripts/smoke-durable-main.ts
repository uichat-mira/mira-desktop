/** Explicit, disposable role-configured real-model smoke for AGT-077.
 * Run each phase in a separate Node process. No real account DB is opened.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { initializeAuthDatabase } from "../src/db/auth.db";
import { initializeModelConfigDatabase } from "../src/db/model-config.db";
import { getDb, modelConfigs, providerConnectionRepository, resetDatabaseClients } from "../src/db";
import { encryptSecret } from "../src/utils/crypto";
import { getTestArtifactDir } from "../src/test-support/artifacts";
import { openConfiguredDurableMain } from "../src/agent/durable-runtime/configured-model";

function configureFixture() {
  assert.equal(process.env.DATABASE_URL, "file::memory:");
  const connection = process.env.RESEARCH_BASE_URL;
  const model = process.env.RESEARCH_MODELS?.split(",")[0]?.trim();
  const authorization = process.env.RESEARCH_API_KEY;
  assert.ok(connection && model && authorization, "Existing authorized research connection required");
  const url = new URL(connection);
  assert.equal(url.protocol, "https:");
  assert.ok(!url.username && !url.password && !url.search && !url.hash);
  initializeAuthDatabase();
  initializeModelConfigDatabase();
  // Stable identity in an in-memory fixture allows a fresh process to bind
  // exactly the same configured llm without persisting its credentials.
  const provider = providerConnectionRepository.create({
    id: "agt-077-fixture-provider",
    templateCode: "openai-compatible-custom",
    providerCode: null,
    displayName: "Isolated AGT-077 fixture",
    baseUrl: connection,
    apiKeyEncrypted: encryptSecret(authorization),
    isSystem: false,
    isEnabled: true,
    status: "idle",
  });
  getDb().delete(modelConfigs).where(eq(modelConfigs.type, "llm")).run();
  getDb().insert(modelConfigs).values({
    id: "agt-077-fixture-llm",
    type: "llm",
    name: model,
    providerConnectionId: provider.id,
    remoteModelId: model,
    params: JSON.stringify({ maxTokens: 1024, contextWindow: 128000, temperature: 0.2 }),
    isDefault: true,
  }).run();
  return model;
}

async function main() {
  const [phase, runId] = process.argv.slice(2);
  assert.ok(phase === "start" || phase === "resume");
  assert.ok(runId && runId !== "." && runId !== ".." && path.basename(runId) === runId);
  const directory = getTestArtifactDir("durable-real", runId);
  const receipt = path.join(directory, "receipt.json");
  const model = configureFixture();
  const session = await openConfiguredDurableMain({ storageRoot: directory, owner: { userId: 1, runId } });
  const timer = setTimeout(() => {
    console.error("Durable real-model smoke deadline exceeded");
    process.exit(2);
  }, 75_000);
  try {
    const first = phase === "start";
    const prior = first ? undefined : JSON.parse(fs.readFileSync(receipt, "utf8"));
    const marker = prior?.marker ?? "REF-" + randomUUID().slice(0, 8);
    const initial = (await session.conversation.context(ctx)).entries;
    if (first) assert.equal(initial.length, 0);
    else {
      assert.notEqual(prior.pid, process.pid);
      assert.equal(session.conversation.id, prior.conversationId);
      assert.deepEqual(initial.map(e => e.id), prior.entryIds);
    }
    const submitted = await session.conversation.submit({
      type: "input",
      requestId: phase,
      content: first ? "My reference code is " + marker + ". Please repeat it."
        : "What was my reference code from the previous turn?",
    }, ctx);
    const result = await submitted.wait(ctx);
    if (result.status !== "done" || result.type === "write") {
      console.log(JSON.stringify({ phase, model, status: result.status, node: process.version }));
      throw new Error("Model submission did not settle with an answer");
    }
    const entries = (await session.conversation.context(ctx)).entries;
    const answer = entries.find(e => e.id === result.answer);
    const text = answer?.model?.flatMap(m => m.role === "assistant" ? m.content : [])
      .filter(p => p.type === "text").map(p => p.text).join("\n") ?? "";
    assert.ok(text.includes(marker), "Answer did not contain the actual reference");
    const report = {
      phase, pass: true, pid: process.pid, node: process.version, model,
      marker, conversationId: session.conversation.id, entryIds: entries.map(e => e.id),
      submissionId: submitted.id, usage: await session.harness.usage(ctx),
    };
    fs.writeFileSync(first ? receipt : path.join(directory, "resume.json"),
      JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report));
  } finally {
    clearTimeout(timer);
    await session.close();
    resetDatabaseClients();
  }
}
main().catch(error => {
  console.error("Durable smoke failed:", error instanceof Error ? error.name : "Unknown error");
  process.exitCode = 1;
});
