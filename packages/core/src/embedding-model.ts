// Desktop wire fields shared by knowledge and memory. Their grants and
// credential-retention rules are intentionally separate.
export interface EmbeddingSettings {
  provider: "builtin" | "cloudflare" | "openai-compatible";
  model: string;
  dimensions: number;
  endpoint: string;
  allowCloudTextEgress: boolean;
}

export const BUILTIN_EMBEDDING = {
  provider: "builtin",
  model: "bge-small-zh-v1.5",
  dimensions: 512,
  endpoint: "",
  allowCloudTextEgress: false,
} as const satisfies EmbeddingSettings;

export function validEmbeddingDimensions(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 8192;
}
