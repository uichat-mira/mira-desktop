import { createProxyAwareFetch } from "./model-network.js";
import {
  isCloudflareBaseUrl,
  normalizeCloudflareOpenAICompatibleBaseUrl,
} from "@/services/cloudflare-provider.js";
import { resolveArkPlanModelsUrl } from "@/services/ark-plan-adapter.js";

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");
const GOOGLE_OPENAI_COMPATIBLE_BASE_URL =
  "https://generativelanguage.googleapis.com/v1beta/openai";

const isGoogleGenerativeLanguageBaseUrl = (baseUrl: string) => {
  const normalized = trimTrailingSlash(baseUrl.trim()).toLowerCase();
  return (
    normalized === "https://generativelanguage.googleapis.com" ||
    normalized === "https://generativelanguage.googleapis.com/v1beta"
  );
};

export const normalizeOpenAICompatibleBaseUrl = (baseUrl: string) => {
  if (isCloudflareBaseUrl(baseUrl)) {
    return normalizeCloudflareOpenAICompatibleBaseUrl(baseUrl);
  }

  if (isGoogleGenerativeLanguageBaseUrl(baseUrl)) {
    return GOOGLE_OPENAI_COMPATIBLE_BASE_URL;
  }

  const normalized = trimTrailingSlash(baseUrl.trim());
  if (
    normalized.match(/\/v\d+$/) ||
    normalized.match(/\/v\d+beta\/openai$/i) ||
    normalized.endsWith("/openai")
  ) {
    return normalized;
  }
  return `${normalized}/v1`;
};

export const createOpenAICompatibleModelsUrl = (baseUrl: string) =>
  resolveArkPlanModelsUrl(baseUrl) ??
  `${normalizeOpenAICompatibleBaseUrl(baseUrl)}/models`;

const getAuthHeaders = (apiKey: string): Record<string, string> => {
  const trimmedApiKey = apiKey.trim();
  if (!trimmedApiKey) {
    return {};
  }

  return {
    Authorization: `Bearer ${trimmedApiKey}`,
  };
};

export const listOpenAICompatibleModels = async (
  baseUrl: string,
  apiKey: string,
) => {
  const response = await createProxyAwareFetch()(
    createOpenAICompatibleModelsUrl(baseUrl),
    {
      method: "GET",
      headers: getAuthHeaders(apiKey),
    },
  );

  if (!response.ok) {
    throw new Error(
      `Failed to list models: ${response.status} ${response.statusText}`,
    );
  }

  const payload = (await response.json()) as {
    data?: Array<{ id?: string }>;
  };

  return (payload.data ?? [])
    .filter((model): model is { id: string } => typeof model.id === "string")
    .map((model) => ({
      id: model.id,
      name: model.id,
      raw: model,
    }));
};
