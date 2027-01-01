import { BUILTIN_EMBEDDING, type EmbeddingSettings, validEmbeddingDimensions } from "@ui-chat-mira/core";
import type { AtlasModelConfig, AtlasModelProvider, AtlasModelSaveInput, AtlasModelView } from "@/shared/api/atlas";

export function initialModelForm(provider: AtlasModelProvider): EmbeddingSettings {
  if (provider === "builtin") return { ...BUILTIN_EMBEDDING };
  return { provider, model: "", dimensions: 1024, endpoint: "", allowCloudTextEgress: false };
}

export function formFromView(view: AtlasModelView | null): EmbeddingSettings {
  if (!view?.config) return initialModelForm("cloudflare");
  const { provider, model, dimensions, endpoint, allowCloudTextEgress } = view.config;
  return { provider, model, dimensions, endpoint, allowCloudTextEgress };
}

export function patchModelForm(current: EmbeddingSettings, patch: Partial<EmbeddingSettings>): EmbeddingSettings {
  const next = { ...current, ...patch };
  // Consent applies to the destination and model shown when the user checked the box.
  if (
    next.provider !== current.provider ||
    next.endpoint.trim() !== current.endpoint.trim() ||
    next.model.trim() !== current.model.trim() ||
    next.dimensions !== current.dimensions
  ) {
    next.allowCloudTextEgress = false;
  }
  return next;
}

type ModelFormError =
  | "modelRequired"
  | "accountRequired"
  | "endpointRequired"
  | "dimensionsInvalid"
  | "endpointCredentialRequired"
  | "credentialRequired";

export function prepareModelSave(
  form: EmbeddingSettings,
  credential: string,
  config: AtlasModelConfig | null,
): { input: AtlasModelSaveInput } | { error: ModelFormError } {
  const model = form.model.trim();
  const endpoint = form.endpoint.trim();
  const secret = credential.trim();
  const cloud = form.provider !== "builtin";
  if (!model) return { error: "modelRequired" };
  if (cloud && !endpoint) {
    return { error: form.provider === "cloudflare" ? "accountRequired" : "endpointRequired" };
  }
  if (!validEmbeddingDimensions(form.dimensions)) return { error: "dimensionsInvalid" };
  if (cloud && !secret) {
    if (!config || config.provider !== form.provider || config.endpoint !== endpoint) {
      return { error: "endpointCredentialRequired" };
    }
    if (!config.hasCredential) return { error: "credentialRequired" };
  }
  return { input: { ...form, model, endpoint, ...(secret ? { credential: secret } : {}) } };
}
