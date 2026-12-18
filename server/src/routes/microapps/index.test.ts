import assert from "node:assert/strict";
import fs from "node:fs";
import { afterAll, test } from "vitest";
import Fastify from "fastify";
import { createAccessToken, initializeAuthDatabase } from "@/db/auth.db";
import { resetDatabaseClients } from "@/db/index.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db";
import { initializeModelConfigDatabase } from "@/db/model-config.db";
import { userRepository } from "@/db/repositories/index.js";
import { initializeRoleDatabase } from "@/db/role.db";
import { initializeThreadDatabase } from "@/db/thread.db";
import { getLoggerConfig } from "@/logger";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";
import { sendRouteError } from "@/utils/route-errors.js";
import microappsRoute from "./index.js";
import type { TtsService } from "@/microapps/tts/index.js";

const testDbPath = createTimestampedTestArtifactPath(
  "db",
  "rag-demo-microapps-routes",
  ".sqlite",
);

process.env.DATABASE_URL = `file:${testDbPath}`;
resetDatabaseClients();

initializeAuthDatabase();
initializeModelConfigDatabase();
initializeKnowledgeBaseDatabase();
initializeThreadDatabase();
initializeRoleDatabase();

afterAll(() => {
  resetDatabaseClients();
  try {
    fs.rmSync(testDbPath, { force: true });
  } catch {
    // ignore cleanup failure on Windows file locking
  }
});

const createApp = async (
  ttsService: TtsService = {
    async getOverview() {
      return {
        providers: [],
        recentJobs: [],
      };
    },
    getProvider() {
      return null;
    },
    updateProvider(providerId) {
      return {
        id: providerId,
        providerId,
        displayName: providerId,
        enabled: true,
        config: {},
        createdAt: "2026-07-06T12:00:00.000Z",
        updatedAt: "2026-07-06T12:00:00.000Z",
      };
    },
    async listVoices() {
      return [];
    },
    async getGptSovitsCatalog() {
      return {
        serviceUrl: "http://127.0.0.1:9872",
        gptModelOptions: [],
        sovitsModelOptions: [],
        languageOptions: [],
        cutMethodOptions: [],
        sampleStepOptions: [],
        defaults: {
          serviceUrl: "http://127.0.0.1:9872",
          promptText: "",
          gptModel: "",
          sovitsModel: "",
          promptLanguage: "中文",
          textLanguage: "中文",
          cutMethod: "不切",
          sampleSteps: 8,
          speed: 1,
          pauseSecond: 0.3,
          temperature: 1,
          topK: 15,
          topP: 1,
        },
      };
    },
    getApiProviderCatalog() {
      return {
        configured: false,
        supported: false,
        providerConnectionId: null,
        providerDisplayName: "",
        providerCode: null,
        providerTemplateCode: null,
        baseUrl: "",
        modelId: "",
        modelName: "",
        errorMessage: "voice model is not configured",
      };
    },
    getSynthesis() {
      return null;
    },
    async synthesize() {
      throw new Error("not implemented");
    },
    async synthesizeGptSovits() {
      throw new Error("not implemented");
    },
  },
) => {
  const app = Fastify({
    logger: getLoggerConfig(),
    serializerOpts: { encoding: "utf8" },
  });
  app.setErrorHandler(sendRouteError);
  await app.register(microappsRoute, {
    ttsService,
  });
  return app;
};

const createToken = () => {
  const user = userRepository.create({
    username: `image-generation-user-${crypto.randomUUID()}`,
    passwordHash: "hash",
    role: "user",
    isActive: true,
  });

  return createAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });
};

test("retired studio cannot submit or read jobs, and readiness requires auth", async () => {
  const app = await createApp();
  try {
    const headers = {authorization: "Bearer " + createToken()};
    for (const suffix of ["", "/job", "/job/progress", "/job/events", "/job/artifacts/id/content"]) {
      const response = await app.inject({method: suffix ? "GET" : "POST", url: "/microapps/image-generation/generations" + suffix, headers});
      assert.equal(response.statusCode, 404);
    }
    const url = "/microapps/image-generation/readiness";
    assert.equal((await app.inject({url})).statusCode, 401);
    assert.equal((await app.inject({url, headers})).statusCode, 200);
  } finally { await app.close(); }
});

test("retired ComfyUI routes are unavailable even to an authenticated caller", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    for (const [method, path] of [
      ["GET", "connections"], ["POST", "connections"], ["PATCH", "connections/old"],
      ["POST", "connections/old/test"], ["GET", "flows"], ["POST", "flows"], ["PATCH", "flows/old"],
    ] as const) {
      const response = await app.inject({ method, url: "/microapps/image-generation/comfyui/" + path, headers });
      assert.equal(response.statusCode, 404, response.body);
    }
  } finally {
    await app.close();
  }
});

test("retired external expert endpoints are not registered", async () => {
  const app = await createApp();
  try {
    const headers = { authorization: "Bearer " + createToken() };
    for (const { method, url } of [
      { method: "GET", url: "/microapps/external-experts" },
      { method: "POST", url: "/microapps/external-experts" },
      { method: "POST", url: "/microapps/external-experts/legacy/connect" },
      { method: "POST", url: "/microapps/external-experts/legacy/consult" },
    ] as const) {
      const response = await app.inject({ method, url, headers });
      assert.equal(response.statusCode, 404, response.body);
    }
  } finally {
    await app.close();
  }
});

test("retired News Hub and Mail Center endpoints are not registered", async () => {
  const app = await createApp();
  for (const url of ["/microapps/news-hub/overview", "/microapps/news-hub/config", "/microapps/news-hub/feeds", "/microapps/mail-center/overview", "/microapps/mail-center/accounts/legacy/messages/legacy", "/microapps/codegraph/report"]) {
    const response = await app.inject({ method: "GET", url, headers: { authorization: "Bearer " + createToken() } });
    assert.equal(response.statusCode, 404, response.body);
  }
  await app.close();
});

test("microapps provider config routes save and reload TTS configuration", async () => {
  const app = await createApp();
  const token = createToken();
  const payload = {
    kind: "volcengine",
    baseUrl: "https://openspeech.bytedance.com/api/v3/tts",
    apiKey: "test-api-key",
    modelId: "seed-tts-2.0",
  } as const;

  const saveResponse = await app.inject({
    method: "PUT",
    url: "/microapps/provider-config/tts",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload,
  });

  assert.equal(saveResponse.statusCode, 200, saveResponse.body);
  assert.equal(saveResponse.json().data.kind, payload.kind);
  assert.equal(saveResponse.json().data.modelId, payload.modelId);

  const getResponse = await app.inject({
    method: "GET",
    url: "/microapps/provider-config/tts",
    headers: { authorization: `Bearer ${token}` },
  });

  assert.equal(getResponse.statusCode, 200, getResponse.body);
  assert.equal(getResponse.json().data.baseUrl, payload.baseUrl);
  assert.equal(getResponse.json().data.apiKey, payload.apiKey);

  const invalid = await app.inject({
    method: "PUT", url: "/microapps/provider-config/image_generation",
    headers: { authorization: "Bearer " + token }, payload: { ...payload, kind: "volcengine" },
  });
  assert.equal(invalid.statusCode, 400);
  const imageSaveResponse = await app.inject({
    method: "PUT",
    url: "/microapps/provider-config/image_generation",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: {
      ...payload,
      kind: "openai-compatible",
      modelId: "gpt-image-1",
    },
  });

  assert.equal(imageSaveResponse.statusCode, 200, imageSaveResponse.body);
  assert.equal(imageSaveResponse.json().data.app, "image_generation");
  assert.equal(imageSaveResponse.json().data.modelId, "gpt-image-1");
  const headers = { authorization: "Bearer " + token };
  const url = "/microapps/image-generation/enabled";
  for (const enabled of [false, true]) {
    const toggle = await app.inject({method:"PUT", url, headers, payload:{enabled}});
    assert.equal(toggle.statusCode, 200);
    assert.deepEqual(toggle.json().data, {enabled});
    const saved = await app.inject({method:"GET",url:"/microapps/provider-config/image_generation",headers});
    assert.equal(saved.json().data.enabled, enabled);
    assert.equal(saved.json().data.apiKey, payload.apiKey);
  }

  await app.close();
});

test("microapps tts overview route returns provider and recent job state", async () => {
  const app = await createApp(
    {
      async getOverview() {
        return {
          providers: [
            {
              id: "provider-1",
              providerId: "windows_builtin",
              displayName: "Windows Built-in Voice",
              enabled: true,
              config: {},
              createdAt: "2026-07-06T12:00:00.000Z",
              updatedAt: "2026-07-06T12:00:00.000Z",
            },
          ],
          recentJobs: [
            {
              id: "tts-job-1",
              providerId: "windows_builtin",
              status: "succeeded",
              text: "hello",
              voice: "Voice-A",
              requestConfig: { rate: 0, volume: 100 },
              outputPath: "D:\\tmp\\tts-job-1.wav",
              mimeType: "audio/wav",
              errorMessage: null,
              createdAt: "2026-07-06T12:00:00.000Z",
              updatedAt: "2026-07-06T12:00:00.000Z",
              completedAt: "2026-07-06T12:00:01.000Z",
            },
          ],
        };
      },
      getProvider() {
        return null;
      },
      updateProvider(providerId) {
        return {
          id: "provider-1",
          providerId,
          displayName: "Windows Built-in Voice",
          enabled: true,
          config: {},
          createdAt: "2026-07-06T12:00:00.000Z",
          updatedAt: "2026-07-06T12:00:00.000Z",
        };
      },
      async listVoices() {
        return [];
      },
      async getGptSovitsCatalog() {
        return {
          serviceUrl: "http://127.0.0.1:9872",
          gptModelOptions: [],
          sovitsModelOptions: [],
          languageOptions: [],
          cutMethodOptions: [],
          sampleStepOptions: [],
          defaults: {
            serviceUrl: "http://127.0.0.1:9872",
            promptText: "",
            gptModel: "",
            sovitsModel: "",
            promptLanguage: "中文",
            textLanguage: "中文",
            cutMethod: "不切",
            sampleSteps: 8,
            speed: 1,
            pauseSecond: 0.3,
            temperature: 1,
            topK: 15,
            topP: 1,
          },
        };
      },
      getApiProviderCatalog() {
        return {
          configured: false,
          supported: false,
          providerConnectionId: null,
          providerDisplayName: "",
          providerCode: null,
          providerTemplateCode: null,
          baseUrl: "",
          modelId: "",
          modelName: "",
          errorMessage: "voice model is not configured",
        };
      },
      getSynthesis() {
        return null;
      },
      async synthesize() {
        throw new Error("not implemented");
      },
      async synthesizeGptSovits() {
        throw new Error("not implemented");
      },
    },
  );
  const token = createToken();

  const response = await app.inject({
    method: "GET",
    url: "/microapps/tts/overview",
    headers: {
      authorization: `Bearer ${token}`,
    },
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().data.providers[0].providerId, "windows_builtin");
  assert.equal(response.json().data.recentJobs[0].id, "tts-job-1");

  await app.close();
});

test("microapps GPT-SoVITS synthesis route returns bad request when synthesis job failed", async () => {
  const app = await createApp(
    {
      async getOverview() {
        return {
          providers: [],
          recentJobs: [],
        };
      },
      getProvider() {
        return null;
      },
      updateProvider(providerId) {
        return {
          id: "provider-1",
          providerId,
          displayName: "GPT-SoVITS",
          enabled: true,
          config: {},
          createdAt: "2026-07-06T12:00:00.000Z",
          updatedAt: "2026-07-06T12:00:00.000Z",
        };
      },
      async listVoices() {
        return [];
      },
      async getGptSovitsCatalog() {
        return {
          serviceUrl: "http://127.0.0.1:9872",
          gptModelOptions: [],
          sovitsModelOptions: [],
          languageOptions: [],
          cutMethodOptions: [],
          sampleStepOptions: [],
          defaults: {
            serviceUrl: "http://127.0.0.1:9872",
            promptText: "",
            gptModel: "",
            sovitsModel: "",
            promptLanguage: "中文",
            textLanguage: "中文",
            cutMethod: "不切",
            sampleSteps: 8,
            speed: 1,
            pauseSecond: 0.3,
            temperature: 1,
            topK: 15,
            topP: 1,
          },
        };
      },
      getApiProviderCatalog() {
        return {
          configured: false,
          supported: false,
          providerConnectionId: null,
          providerDisplayName: "",
          providerCode: null,
          providerTemplateCode: null,
          baseUrl: "",
          modelId: "",
          modelName: "",
          errorMessage: "voice model is not configured",
        };
      },
      getSynthesis() {
        return null;
      },
      async synthesize() {
        throw new Error("not implemented");
      },
      async synthesizeGptSovits() {
        return {
          id: "tts-job-gpt-failed",
          providerId: "gpt_sovits",
          status: "failed",
          text: "hello",
          voice: null,
          requestConfig: {},
          outputPath: null,
          mimeType: null,
          errorMessage: "upstream get_tts_wav failed",
          createdAt: "2026-07-06T12:00:00.000Z",
          updatedAt: "2026-07-06T12:00:00.000Z",
          completedAt: "2026-07-06T12:00:01.000Z",
        };
      },
    },
  );
  const token = createToken();

  const response = await app.inject({
    method: "POST",
    url: "/microapps/tts/gpt-sovits/syntheses",
    headers: {
      authorization: `Bearer ${token}`,
    },
    payload: {
      text: "hello",
      refAudioPath: "D:\\voice\\ref.wav",
      promptText: "",
      promptLanguage: "中文",
      textLanguage: "中文",
      gptModel: "",
      sovitsModel: "",
      cutMethod: "不切",
      sampleSteps: 8,
      speed: 1,
      pauseSecond: 0.3,
      temperature: 1,
      topK: 15,
      topP: 1,
    },
  });

  assert.equal(response.statusCode, 400, response.body);
  assert.equal(response.json().message, "upstream get_tts_wav failed");

  await app.close();
});
