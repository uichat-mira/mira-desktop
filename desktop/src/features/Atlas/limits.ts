export const ATLAS_DOCUMENT_LIMITS = {
  maxContentBytes: 2 * 1024 * 1024,
  maxContentChars: 1_000_000,
  maxBatchItems: 50,
  maxRequestBytes: 16 * 1024 * 1024,
  maxTitleChars: 300,
  maxFileNameChars: 255,
} as const;

export const ATLAS_SUPPORTED_EXTENSIONS = [".md", ".markdown", ".txt"] as const;
