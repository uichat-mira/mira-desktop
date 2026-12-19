import {
  createImageGenerationJob,
  transitionImageGenerationJob,
} from "./job-lifecycle.js";
import type {
  ImageGenerationAdapterRunResult,
  ImageGenerationArtifactCandidate,
  ImageGenerationCreateRequest,
  ImageGenerationJob,
  ImageGenerationJobError,
  ImageGenerationRequestSummary,
  ImageGenerationServiceDeps,
} from "./types.js";

const defaultNow = () => new Date().toISOString();
const defaultCreateId = () =>
  `imggen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

const summarizeRequest = (
  request: ImageGenerationCreateRequest,
): ImageGenerationRequestSummary => ({
  providerId: request.providerId,
  model: request.model,
  prompt: request.prompt,
  size: request.size,
  count: request.count,
  providerParamKeys: Object.keys(request.providerParams ?? {}).sort(),
});

const normalizeUnknownError = (
  error: unknown,
  fallbackCode: string,
): ImageGenerationJobError => {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    "message" in error &&
    typeof error.code === "string" &&
    typeof error.message === "string"
  ) {
    return {
      code: error.code,
      message: error.message,
      retryable:
        "retryable" in error && typeof error.retryable === "boolean"
          ? error.retryable
          : undefined,
      details:
        "details" in error &&
        typeof error.details === "object" &&
        error.details !== null
          ? (error.details as Record<string, unknown>)
          : undefined,
    };
  }

  if (error instanceof Error) {
    return {
      code: fallbackCode,
      message: error.message,
    };
  }

  return {
    code: fallbackCode,
    message: "Unknown image generation failure.",
  };
};

const resolveArtifacts = async (
  deps: ImageGenerationServiceDeps,
  job: ImageGenerationJob,
  artifacts: ImageGenerationArtifactCandidate[] | undefined,
) => {
  if (!artifacts?.length) {
    return job.artifacts;
  }

  return deps.artifactStore.materializeArtifacts({
    job,
    artifacts,
  });
};

export class ImageGenerationProviderNotFoundError extends Error {
  constructor(providerId: string) {
    super(`Image generation provider is not registered: ${providerId}`);
    this.name = "ImageGenerationProviderNotFoundError";
  }
}

export class ImageGenerationRequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageGenerationRequestValidationError";
  }
}

const validateCreateRequest = (request: ImageGenerationCreateRequest) => {
  const hasPrompt = Boolean(request.prompt?.trim());

  if (!hasPrompt) {
    throw new ImageGenerationRequestValidationError(
      "Image generation request must include a prompt.",
    );
  }
};

export class ImageGenerationService {
  private readonly deps: Required<ImageGenerationServiceDeps>;

  constructor(deps: ImageGenerationServiceDeps) {
    this.deps = {
      ...deps,
      now: deps.now ?? defaultNow,
      createId: deps.createId ?? defaultCreateId,
    };
  }

  async createGeneration(request: ImageGenerationCreateRequest) {
    validateCreateRequest(request);

    const adapter = this.deps.adapterRegistry.getAdapter(request.providerId);
    if (!adapter) {
      throw new ImageGenerationProviderNotFoundError(request.providerId);
    }

    const createdAt = this.deps.now();
    const job = createImageGenerationJob({
      id: this.deps.createId(),
      providerId: request.providerId,
      executionKind: adapter.executionKind,
      requestSummary: summarizeRequest(request),
      createdAt,
    });

    await this.deps.jobStore.create(job);

    return this.runAdapter(job, async () =>
      adapter.startGeneration({
        job,
        request,
        requestSummary: job.requestSummary,
      }),
    );
  }

  private async runAdapter(
    job: ImageGenerationJob,
    invoke: () => Promise<ImageGenerationAdapterRunResult>,
  ) {
    try {
      const result = await invoke();
      const artifacts = await resolveArtifacts(this.deps, job, result.artifacts);
      const nextJob = transitionImageGenerationJob(job, result.status, {
        at: this.deps.now(),
        artifacts,
        error: result.error,
        meta: result.meta,
        clearError: result.status !== "failed" && result.status !== "blocked",
      });

      await this.deps.jobStore.update(nextJob);
      return nextJob;
    } catch (error) {
      const failedJob = transitionImageGenerationJob(job, "failed", {
        at: this.deps.now(),
        error: normalizeUnknownError(error, "IMAGE_GENERATION_EXECUTION_FAILED"),
      });

      await this.deps.jobStore.update(failedJob);
      return failedJob;
    }
  }
}

export const createImageGenerationService = (deps: ImageGenerationServiceDeps) =>
  new ImageGenerationService(deps);
