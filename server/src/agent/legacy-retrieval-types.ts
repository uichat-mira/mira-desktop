// Historical checkpoint and message evidence shape only; no retrieval runtime.
export type RetrieveHitMode = "vector" | "lexical";
export type RetrieveMatchType = RetrieveHitMode | "hybrid";

export interface RetrievedChunk {
  chunkId: number;
  documentId: string;
  documentName: string;
  content: string;
  score: number;
  rawScore?: number;
  matchType?: RetrieveMatchType;
  hitModes?: RetrieveHitMode[];
  citation?: {
    sourceType: string;
    sourceId: string;
    captureId: string | null;
    evidenceUnitId: string | null;
    topicId: string | null;
    viewpointVersionId: string | null;
    references: Array<{
      captureId: string | null;
      evidenceUnitId: string | null;
      sourceLocator?: Record<string, unknown>;
    }>;
  };
}
