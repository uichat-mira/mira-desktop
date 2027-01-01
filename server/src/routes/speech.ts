import path from "node:path";
import { registerStorageOwner } from "@/services/storage-expiry.js";
import type { FastifyPluginAsync } from "fastify";
import { success } from "@/utils/index.js";
import { badRequest, routeHandler } from "@/utils/route-errors.js";
import type { TtsService, TtsProviderId } from "@/speech/index.js";
import type { SpeechUpdate } from "@/db/repositories/speech-settings.repository.js";
import { ttsProviderIds } from "@/db/repositories/tts-provider-configs.repository.js";

import { localLanguages, transcribeLocal } from "@/speech/local-dictation.js";
import { inputSettings, saveInputSettings, transcriptionTarget, type InputSettings } from "@/db/repositories/speech-input.repository.js";

const providerSchema = {
  type: "object",
  required: ["providerId"],
  properties: { providerId: { type: "string", enum: ttsProviderIds } },
} as const;

const speechRoutes: FastifyPluginAsync<{ ttsService: TtsService }> = async (app, { ttsService }) => {
  app.get("/speech/input", routeHandler("Failed to read speech input", async () => success(inputSettings())));
  app.get("/speech/input/languages", routeHandler("Failed to list installed languages", async () =>
    success({ languages: await localLanguages() })));
  app.put("/speech/input", {
    schema: { body: {
      type: "object", required: ["baseUrl", "modelId", "language", "deviceId"], additionalProperties: false,
      properties: {
        engine: { type: "string", enum: ["api", "macos"] }, localLanguage: { type: "string" },
        baseUrl: { type: "string" }, modelId: { type: "string" }, language: { type: "string" },
        deviceId: { type: "string" }, apiKey: { type: "string" },
      },
    } },
  }, routeHandler("Failed to save speech input", async request => {
    try {
      const input = request.body as InputSettings;
      if (input.engine === "macos" && !(await localLanguages()).includes(input.localLanguage ?? "")) {
        throw badRequest("请先安装所选的系统识别语言。");
      }
      return success(saveInputSettings(input));
    } catch (error) {
      if (error instanceof TypeError || (error instanceof Error && error.message === "Invalid transcription settings")) {
        throw badRequest("请检查转写服务地址、模型和两位语言代码。");
      }
      throw error;
    }
  }));

  app.post("/speech/transcriptions", routeHandler("Transcription failed", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    if (!request.isMultipart()) throw badRequest("需要录音文件。");
    const revision = Number((request.query as { revision?: string }).revision);
    const file = await request.file({ limits: { files: 1, fileSize: 16000 * 2 * 900 } });
    if (!file) throw badRequest("需要录音文件。");
    const bytes = await file.toBuffer();
    if (!bytes.length || file.file.truncated) throw badRequest("录音为空或过长。");
    const target = transcriptionTarget(revision);
    if (!target) throw badRequest("语音输入配置已变更，请重新录音。");
    const controller = new AbortController();
    const stop = () => controller.abort();
    reply.raw.once("close", stop);
    try {
      if (target.engine === "macos") {
        if (file.mimetype !== "audio/pcm") throw badRequest("本地听写需要 PCM 录音。");
        return success({ text: await transcribeLocal(target.language, bytes, controller.signal) });
      }
      if (file.mimetype !== "audio/webm" || bytes.length > 25 * 1024 * 1024) {
        throw badRequest("需要不超过 25 MiB 的 WebM 录音。");
      }
      const body = new FormData();
      body.append("file", new Blob([new Uint8Array(bytes)], { type: "audio/webm" }), "recording.webm");
      body.append("model", target.modelId);
      if (target.language) body.append("language", target.language);
      const response = await fetch(target.baseUrl + "/audio/transcriptions", {
        method: "POST", body, redirect: "error",
        headers: target.apiKey ? { Authorization: "Bearer " + target.apiKey } : {},
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw badRequest("转写服务返回 HTTP " + response.status);
      }
      const result = await response.json() as { text?: unknown };
      if (typeof result?.text !== "string" || !result.text.trim()) throw badRequest("没有识别到文字。");
      return success({ text: result.text.trim() });
    } catch (error) {
      if (error instanceof TypeError || error instanceof SyntaxError || error instanceof DOMException) {
        throw badRequest("转写失败，请检查网络和服务配置。");
      }
      throw error;
    } finally {
      reply.raw.off("close", stop);
    }
  }));

  app.get("/speech/settings", routeHandler("Failed to load speech settings", async () =>
    success(ttsService.getOverview()),
  ));

  const settingsSchema = {
    schema: {
      params: providerSchema,
      body: {
        type: "object", required: ["config"], additionalProperties: false,
        properties: {
          config: { type: "object" },
          api: {
            type: "object", required: ["baseUrl", "modelId"], additionalProperties: false,
            properties: { baseUrl: { type: "string" }, modelId: { type: "string" }, apiKey: { type: "string" } },
          },
        },
      },
    },
  };
  app.post("/speech/preview/:providerId", settingsSchema, routeHandler("Failed to preview speech", async (request, reply) => {
    const { providerId } = request.params as { providerId: TtsProviderId };
    const controller = new AbortController();
    const stop = () => controller.abort();
    reply.raw.once("close", stop);
    reply.header("Cache-Control", "no-store");
    try {
      return success(await ttsService.preview(providerId, request.body as SpeechUpdate, controller.signal));
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : "试听失败");
    } finally {
      reply.raw.off("close", stop);
    }
  }));

  app.put("/speech/settings/:providerId", settingsSchema, routeHandler("Failed to save speech settings", async request => {
    const { providerId } = request.params as { providerId: TtsProviderId };
    try {
      return success(ttsService.updateProvider(providerId, request.body as SpeechUpdate));
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : "无法保存语音配置");
    }
  }));

  app.get("/speech/voices", { schema: { querystring: providerSchema } },
    routeHandler("Failed to list speech voices", async request => {
      const { providerId } = request.query as { providerId: TtsProviderId };
      return success({ voices: await ttsService.listVoices(providerId) });
    }),
  );

  app.post("/speech/syntheses", {
    schema: { body: {
      type: "object", required: ["text"],
      properties: { text: { type: "string", minLength: 1 } },
    } },
  }, routeHandler("Failed to synthesize speech", async request => {
    const body = request.body as { text: string; providerId?: unknown };
    if ("providerId" in body) throw badRequest("请在语音设置中选择引擎。");
    let job;
    try {
      job = await ttsService.synthesize(body);
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : "语音合成失败");
    }
    if (job.status === "failed") {
      if (job.outputPath && request.authUser) {
        try {
          await registerStorageOwner(request.authUser.id, "tts", path.basename(job.outputPath));
        } catch {
          // Leave unclaimed files alone and preserve the original synthesis error.
          request.log.warn({ jobId: job.id }, "Failed to record partial voice output");
        }
      }
      throw badRequest(job.errorMessage || "语音合成失败");
    }
    return success({ job });
  }));
};

export default speechRoutes;
