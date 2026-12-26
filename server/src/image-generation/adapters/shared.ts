import type {
  ImageGenerationArtifactCandidate,
} from "../core/types.js";
import type {
  HttpRequest,
  HttpResponse,
  ImageGenerationAdapterContext,
} from "./types.js";

export function createFetchAdapterContext(
  fetchImpl: typeof fetch = fetch,
): ImageGenerationAdapterContext {
  return {
    async http(request) {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        signal: request.timeoutMs
          ? AbortSignal.timeout(request.timeoutMs)
          : undefined,
      });
      return response as HttpResponse;
    },
  };
}

export async function readJsonResponse<T>(
  response: HttpResponse,
): Promise<T> {
  return (await response.json()) as T;
}

export async function buildErrorMessage(response: HttpResponse): Promise<string> {
  try {
    const payload = (await response.json()) as Record<string, unknown>;
    const message =
      typeof payload.message === "string"
        ? payload.message
        : typeof payload.error === "string"
          ? payload.error
          : JSON.stringify(payload);
    return `HTTP ${response.status}: ${message}`;
  } catch {
    return `HTTP ${response.status}: ${await response.text()}`;
  }
}

export function ensurePrompt(
  providerId: string,
  prompt: string | undefined,
): string {
  if (!prompt || !prompt.trim()) {
    throw new Error(`${providerId} adapter requires a prompt.`);
  }
  return prompt.trim();
}

export function joinUrl(baseUrl: string, path: string): string {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return new URL(path.replace(/^\//, ""), normalizedBase).toString();
}

export function extractRemoteImageCandidates(
  urls: Array<string | undefined>,
  mimeType = "image/png",
): ImageGenerationArtifactCandidate[] {
  return urls
    .filter((url): url is string => Boolean(url))
    .map((remoteUrl) => ({
      type: "image",
      mimeType,
      source: "remote-url" as const,
      remoteUrl,
    }));
}

export async function expectOk(
  response: HttpResponse,
  request: HttpRequest,
): Promise<void> {
  if (response.status >= 200 && response.status < 300) {
    return;
  }
  const message = await buildErrorMessage(response);
  throw new Error(`${request.method} ${request.url} failed. ${message}`);
}
