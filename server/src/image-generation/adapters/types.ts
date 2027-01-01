import type {
  ImageGenerationProviderAdapter,
} from "../core/types.js";

export type HttpRequest = {
  url: string;
  method: "POST";
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
};

export type HttpResponse = {
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
};

export type ImageGenerationAdapterContext = {
  http(request: HttpRequest): Promise<HttpResponse>;
};

export type AdapterFactoryOptions = {
  context?: ImageGenerationAdapterContext;
};

export type ProviderAdapter = ImageGenerationProviderAdapter;
