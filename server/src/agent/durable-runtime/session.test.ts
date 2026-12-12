import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "pi-ai-durable";
import { fauxAssistantMessage, fauxProvider } from "pi-ai-durable/providers/faux";
import { expect, test } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts";
import { openDurableCandidate } from "./session";

function fixture() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models, model: { provider: "faux", modelId: "faux-1" } };
}

test("native SQLite Session reopens committed entries and isolates owners", async () => {
  const storageRoot = await mkdtemp(path.join(getTestArtifactDir("durable"), "session-"));
  const { faux, models, model } = fixture();
  const options = { storageRoot, models, model, owner: { userId: 1, runId: "run" } };
  let session: Awaited<ReturnType<typeof openDurableCandidate>> | undefined;
  try {
    faux.setResponses([fauxAssistantMessage("first answer")]);
    session = await openDurableCandidate(options);
    await expect(openDurableCandidate(options)).rejects.toThrow("already open");
    const first = await session.conversation.submit({ type: "input", content: "first input", requestId: "first" }, ctx);
    expect((await first.wait(ctx)).status).toBe("done");
    const entries = (await session.conversation.context(ctx)).entries;
    expect(JSON.stringify(entries)).toContain("first answer");
    const id = session.conversation.id;
    await session.close();
    session = undefined;

    faux.setResponses([(context) => {
      expect(JSON.stringify(context.messages)).toContain("first answer");
      return fauxAssistantMessage("second answer");
    }]);
    session = await openDurableCandidate(options);
    expect(session.conversation.id).toBe(id);
    expect((await session.conversation.context(ctx)).entries).toEqual(entries);
    const second = await session.conversation.submit({ type: "input", content: "second input", requestId: "second" }, ctx);
    expect((await second.wait(ctx)).status).toBe("done");
    expect(JSON.stringify((await session.conversation.context(ctx)).entries)).toContain("second answer");
    await session.close();
    session = undefined;

    await expect(openDurableCandidate({ ...options, model: { ...model, modelId: "changed" } }))
      .rejects.toThrow("model binding changed");
    for (const owner of [{ userId: 2, runId: "run" }, { userId: 1, runId: "other" }]) {
      session = await openDurableCandidate({ ...options, owner });
      expect((await session.conversation.context(ctx)).entries).toEqual([]);
      await session.close();
      session = undefined;
    }
    await expect(openDurableCandidate({ ...options, owner: { userId: 0, runId: "run" } })).rejects.toThrow("ownership");
  } finally {
    await session?.close();
    await rm(storageRoot, { recursive: true, force: true });
  }
}, 20_000);

test("native retry wakes after transient model failure without host polling", async () => {
  const storageRoot = await mkdtemp(path.join(getTestArtifactDir("durable"), "retry-"));
  const { faux, models, model } = fixture();
  faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "fetch failed" }),
    fauxAssistantMessage("recovered"),
  ]);
  const session = await openDurableCandidate({
    storageRoot, models, model, owner: { userId: 1, runId: "retry" },
    settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 10 }, stream: { maxRetries: 0 } },
  });
  try {
    const submission = await session.conversation.submit({ type: "input", content: "retry" }, ctx);
    expect((await submission.wait(ctx)).status).toBe("done");
    expect(faux.state.callCount).toBe(2);
    expect(JSON.stringify((await session.conversation.context(ctx)).entries)).toContain("recovered");
  } finally {
    await session.close();
    await rm(storageRoot, { recursive: true, force: true });
  }
}, 20_000);
