import { createInMemoryImageGenerationJobStore } from "./job-store.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  ImageGenerationProviderNotFoundError,
  ImageGenerationRequestValidationError,
  createImageGenerationService,
} from "../core/service.js";
import type {
  ImageGenerationAdapterRegistry,
  ImageGenerationArtifactStore,
  ImageGenerationProviderAdapter,
} from "../core/types.js";

const createRegistry = (
  adapters: ImageGenerationProviderAdapter[],
): ImageGenerationAdapterRegistry => ({
  getAdapter(providerId) {
    return adapters.find((item) => item.providerId === providerId) ?? null;
  },
});

test("image generation service orchestrates sync adapter and artifact materialization", async () => {
  const calls: string[] = [];
  const adapter: ImageGenerationProviderAdapter = {
    providerId: "provider-sync",
    executionKind: "sync-http",
    async startGeneration({ job, requestSummary }) {
      calls.push(`start:${job.id}:${requestSummary.providerId}`);
      return {
        status: "succeeded",
        artifacts: [
          {
            type: "image",
            mimeType: "image/png",
            source: "remote-url",
            remoteUrl: "https://example.test/result.png",
          },
        ],
      };
    },
  };
  const artifactStore: ImageGenerationArtifactStore = {
    async materializeArtifacts({ job, artifacts }) {
      calls.push(`artifacts:${job.id}:${artifacts.length}`);
      return [
        {
          id: "artifact-1",
          type: "image",
          mimeType: "image/png",
          source: "local-file",
          localPath: `.test-artifact/${job.id}.png`,
        },
      ];
    },
  };

  const service = createImageGenerationService({
    adapterRegistry: createRegistry([adapter]),
    artifactStore,
    jobStore: createInMemoryImageGenerationJobStore(),
    now: () => "2026-07-06T12:00:00.000Z",
    createId: () => "job-sync-1",
  });

  const job = await service.createGeneration({
    providerId: "provider-sync",
    prompt: "sunrise over the lake",
    providerParams: {
      quality: "high",
    },
  });

  assert.deepEqual(calls, [
    "start:job-sync-1:provider-sync",
    "artifacts:job-sync-1:1",
  ]);
  assert.equal(job.status, "succeeded");
  assert.equal(job.executionKind, "sync-http");
  assert.deepEqual(job.requestSummary.providerParamKeys, ["quality"]);
  assert.equal(job.artifacts[0]?.source, "local-file");
});

test("image generation service throws when provider is not registered", async () => {
  const service = createImageGenerationService({
    adapterRegistry: createRegistry([]),
    artifactStore: {
      async materializeArtifacts() {
        return [];
      },
    },
    jobStore: createInMemoryImageGenerationJobStore(),
  });

  await assert.rejects(
    () =>
      service.createGeneration({
        providerId: "missing-provider",
        prompt: "test",
      }),
    ImageGenerationProviderNotFoundError,
  );
});

test("image generation service rejects empty requests without a prompt", async () => {
  const service = createImageGenerationService({
    adapterRegistry: createRegistry([
      {
        providerId: "provider-sync",
        executionKind: "sync-http",
        async startGeneration() {
          return {
            status: "succeeded",
          };
        },
      },
    ]),
    artifactStore: {
      async materializeArtifacts() {
        return [];
      },
    },
    jobStore: createInMemoryImageGenerationJobStore(),
  });

  await assert.rejects(
    () =>
      service.createGeneration({
        providerId: "provider-sync",
      }),
    ImageGenerationRequestValidationError,
  );
});
