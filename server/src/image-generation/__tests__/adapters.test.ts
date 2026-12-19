import { createInMemoryImageGenerationJobStore } from "./job-store.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createOpenAiImagesAdapter,
  type HttpRequest,
  type HttpResponse,
  type ImageGenerationAdapterContext,
} from "../adapters/index.js";
import { createImageGenerationService } from "../core/service.js";
import type { ImageGenerationAdapterRegistry } from "../core/types.js";

function createJsonResponse(payload: unknown, status = 200): HttpResponse {
  return {
    status,
    async json() {
      return payload;
    },
    async text() {
      return JSON.stringify(payload);
    },
  };
}

function createMockContext(
  responder: (request: HttpRequest) => HttpResponse | Promise<HttpResponse>,
): ImageGenerationAdapterContext {
  return {
    http: vi.fn(responder),
  };
}

function createRegistry(adapters: Array<ReturnType<typeof createOpenAiImagesAdapter>>) {
  return {
    getAdapter(providerId: string) {
      return adapters.find((item) => item.providerId === providerId) ?? null;
    },
  } satisfies ImageGenerationAdapterRegistry;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("image-generation adapters", () => {
  it("lets T101 service directly consume the OpenAI adapter contract", async () => {
    const context = createMockContext((request) => {
      expect(request.url).toBe("https://api.openai.com/v1/images/generations");
      const body = JSON.parse(request.body ?? "{}");
      expect(body.prompt).toBe("sunset city");
      return createJsonResponse({
        data: [{ b64_json: "ZmFrZS1pbWFnZS0x", revised_prompt: "revised one" }],
      });
    });
    const adapter = createOpenAiImagesAdapter({
      apiKey: "sk-test",
      context,
    });
    const service = createImageGenerationService({
      adapterRegistry: createRegistry([adapter]),
      artifactStore: {
        async materializeArtifacts({ artifacts }) {
          return artifacts.map((artifact, index) => ({
            id: `artifact-${index + 1}`,
            type: artifact.type,
            mimeType: artifact.mimeType,
            source: "local-file" as const,
            localPath: `.test-artifact/openai-${index + 1}.png`,
          }));
        },
      },
      jobStore: createInMemoryImageGenerationJobStore(),
      now: () => "2026-07-06T12:00:00.000Z",
      createId: () => "job-openai-1",
    });

    const job = await service.createGeneration({
      providerId: "openai_images",
      prompt: "sunset city",
    });

    expect(job.status).toBe("succeeded");
    expect(job.artifacts[0]?.source).toBe("local-file");
  });

  it("normalizes OpenAI image base URLs and strips a pasted Bearer prefix", async () => {
    const context = createMockContext((request) => {
      expect(request.url).toBe("https://api.openai.com/v1/images/generations");
      expect(request.headers?.Authorization).toBe("Bearer sk-test");
      return createJsonResponse({
        data: [{ b64_json: "ZmFrZS1pbWFnZS0x" }],
      });
    });

    const adapter = createOpenAiImagesAdapter({
      apiKey: "Bearer sk-test",
      baseUrl: "https://api.openai.com/images/generations",
      context,
    });

    const result = await adapter.startGeneration({
      job: {} as never,
      request: {
        providerId: "openai_images",
        prompt: "studio portrait",
      },
      requestSummary: {} as never,
    });

    expect(result.status).toBe("succeeded");
  });
});
