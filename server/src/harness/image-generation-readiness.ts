import { imageGenerationSettingsRepository, validImageEndpoint } from "@/db/repositories/image-generation-settings.repository.js";
import type { HarnessToolRuntimeReadiness } from "./runtime-readiness.js";

export function imageReadiness(): HarnessToolRuntimeReadiness {
  try {
    const config = imageGenerationSettingsRepository.credentials();
    if (config && !config.enabled) {
      return { state: "unavailable", code: "image_disabled", reason: "Image generation is disabled." };
    }
    if (config?.modelId.trim() && config.apiKey.trim() && validImageEndpoint(config.baseUrl)) {
      return { state: "ready", reason: "OpenAI Images configuration present." };
    }
  } catch {
    return { state: "unavailable", reason: "Cannot validate image configuration." };
  }
  return { state: "unavailable", reason: "Configure an OpenAI Images endpoint, key and model." };
}
