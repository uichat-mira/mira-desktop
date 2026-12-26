export type ImageGenerationExecutionKind = "sync-http";

export type ImageGenerationJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "blocked";

export type ImageGenerationArtifactSource =
  | "base64"
  | "remote-url"
  | "local-file";

export type ImageGenerationArtifactType = "image";

export type ImageGenerationCreateRequest = {
  providerId: string;
  model?: string;
  prompt?: string;
  size?: string;
  count?: number;
  providerParams?: Record<string, unknown>;
};

export type ImageGenerationRequestSummary = {
  providerId: string;
  model?: string;
  prompt?: string;
  size?: string;
  count?: number;
  providerParamKeys: string[];
};

export type ImageGenerationArtifactSummary = {
  id: string;
  type: ImageGenerationArtifactType;
  mimeType: string;
  source: ImageGenerationArtifactSource;
  localPath?: string;
  remoteUrl?: string;
  expiresAt?: string;
  width?: number;
  height?: number;
  byteSize?: number;
  fileName?: string;
  meta?: Record<string, unknown>;
};

export type ImageGenerationArtifactCandidate = {
  id?: string;
  type: ImageGenerationArtifactType;
  mimeType: string;
  source: "base64" | "remote-url";
  base64Data?: string;
  remoteUrl?: string;
  expiresAt?: string;
  width?: number;
  height?: number;
  byteSize?: number;
  fileName?: string;
  meta?: Record<string, unknown>;
};

export type ImageGenerationJobError = {
  code: string;
  message: string;
  retryable?: boolean;
  details?: Record<string, unknown>;
};

export type ImageGenerationJob = {
  id: string;
  providerId: string;
  executionKind: ImageGenerationExecutionKind;
  status: ImageGenerationJobStatus;
  requestSummary: ImageGenerationRequestSummary;
  artifacts: ImageGenerationArtifactSummary[];
  error?: ImageGenerationJobError;
  meta?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
};

export type ImageGenerationAdapterRunResult = {
  status: ImageGenerationJobStatus;
  artifacts?: ImageGenerationArtifactCandidate[];
  error?: ImageGenerationJobError;
  meta?: Record<string, unknown>;
};

export type ImageGenerationAdapterStartInput = {
  job: ImageGenerationJob;
  request: ImageGenerationCreateRequest;
  requestSummary: ImageGenerationRequestSummary;
};

export interface ImageGenerationProviderAdapter {
  readonly providerId: string;
  readonly executionKind: ImageGenerationExecutionKind;
  startGeneration(
    input: ImageGenerationAdapterStartInput,
  ): Promise<ImageGenerationAdapterRunResult>;
}

export interface ImageGenerationAdapterRegistry {
  getAdapter(providerId: string): ImageGenerationProviderAdapter | null;
}

export interface ImageGenerationArtifactStore {
  materializeArtifacts(input: {
    job: ImageGenerationJob;
    artifacts: ImageGenerationArtifactCandidate[];
  }): Promise<ImageGenerationArtifactSummary[]>;
}

export interface ImageGenerationJobStore {
  create(job: ImageGenerationJob): Promise<void>;
  getById(jobId: string): Promise<ImageGenerationJob | null>;
  update(job: ImageGenerationJob): Promise<void>;
}

export type ImageGenerationServiceDeps = {
  adapterRegistry: ImageGenerationAdapterRegistry;
  artifactStore: ImageGenerationArtifactStore;
  jobStore: ImageGenerationJobStore;
  now?: () => string;
  createId?: () => string;
};
