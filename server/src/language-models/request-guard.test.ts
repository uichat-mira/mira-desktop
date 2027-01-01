import { expect, test, vi } from "vitest";
import { resolveMainModel } from "./main-model";
import { beforeModelSend } from "./request-guard";

// Real Pi provider/auth/payload transformation. The very last HTTP boundary
// records attempts without using a provider, credentials or the user's DB.
const { dispatch } = vi.hoisted(() => ({
  dispatch: vi.fn(
    async () =>
      new Response('{"error":{"message":"fixture"}}', {
        status: 400,
        headers: { "content-type": "application/json" },
      }),
  ),
}));
vi.mock("@/services/model-network", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/model-network")>()),
  createProxyAwareFetch: () => dispatch,
}));
vi.mock("./repository", () => ({
  agentLanguageModelBindings: {
    get: () => ({ main: { providerId: "fixture", modelId: "request-test" } }),
  },
  languageModelProviders: {
    resolve: () => ({
      name: "local",
      protocol: "openai-completions",
      apiKey: "fixture",
      id: "fixture",
      endpoint: "http://127.0.0.1:1/v1",
      models: [{ id: "request-test", name: "test", contextWindow: 32000, maxTokens: 1024 }],
    }),
  },
}));

test("a revocation during payload preparation stops the real Pi HTTP call", async () => {
  const { models, sourceModel } = resolveMainModel(1);
  let stale = false;
  const context = {
    messages: [{ role: "user" as const, timestamp: 1, content: "Synthetic turn" }],
  };
  const check = vi.fn(() => {
    if (stale) throw Error("stale projection");
  });
  const options = {
    [beforeModelSend]: check,
    maxRetries: 0,
    onPayload: () => {
      stale = true;
    },
  };
  const rejected = await models.completeSimple(sourceModel, context, options);
  expect(stale).toBe(true);
  expect(check).toHaveBeenCalled();
  expect(rejected.stopReason).toBe("error");
  expect(dispatch).not.toHaveBeenCalled();
  stale = false;
  await models.completeSimple(sourceModel, context, { ...options, onPayload: undefined });
  expect(dispatch).toHaveBeenCalledOnce();
}, 15000);
