import type {
  AtlasCollection,
  AtlasDocumentIndexStatus,
  AtlasDocumentSummary,
  AtlasIndexStatus,
  AtlasModelView,
} from "@/shared/api/atlas";

export type DocumentDisplayStatus =
  | "retrievable"
  | "indexedNotRetrievable"
  | "pending"
  | "pendingConfiguration"
  | "updateFailed"
  | "excluded";

export interface AtlasOverviewState {
  modelActive: boolean;
  indexReady: boolean;
  targetMatchesActive: boolean;
  activeJobs: number;
  headerState:
    | "loading"
    | "unavailable"
    | "unconfigured"
    | "authorization-required"
    | "no-generation"
    | "fingerprint-mismatch"
    | "pending"
    | "stale"
    | "ready";
}

export function modelIsActive(model: AtlasModelView | null): boolean {
  return model?.status === "configured" && !model.changing && model.config?.allowCloudTextEgress === true && Boolean(model.providerFingerprint);
}

export function indexMatchesModel(
  index: AtlasIndexStatus | null,
  model: AtlasModelView | null,
): boolean {
  if (!index?.activeGeneration || !modelIsActive(model)) return false;
  return index.activeGeneration.fingerprint === model?.providerFingerprint;
}

export function deriveOverview(
  index: AtlasIndexStatus | null,
  model: AtlasModelView | null,
  loading = false,
): AtlasOverviewState {
  const modelActive = modelIsActive(model);
  const indexReady = indexMatchesModel(index, model);
  const targetMatchesActive = Boolean(
    index?.indexTarget &&
      index.activeGeneration &&
      index.indexTarget.descriptor.fingerprint === index.activeGeneration.fingerprint,
  );
  const activeJobs = index ? index.jobs.queued + index.jobs.dispatched : 0;

  let headerState: AtlasOverviewState["headerState"] = "loading";
  if (!loading) {
    if (!model || !index || model.status === "unavailable") headerState = "unavailable";
    else if (model.status === "unconfigured") headerState = "unconfigured";
    else if (model.status === "authorization-required") headerState = "authorization-required";
    else if (!index?.activeGeneration) headerState = "no-generation";
    else if (!indexReady) headerState = "fingerprint-mismatch";
    else if (activeJobs > 0 || !targetMatchesActive) headerState = "pending";
    else if (index.activeGeneration.stale) headerState = "stale";
    else headerState = "ready";
  }

  return {
    modelActive,
    indexReady,
    targetMatchesActive,
    activeJobs,
    headerState,
  };
}

export function documentDisplayStatus(
  document: AtlasDocumentSummary,
  collection: AtlasCollection | undefined,
  index: AtlasIndexStatus | null,
  model: AtlasModelView | null,
): DocumentDisplayStatus {
  if (
    document.status === "disabled" ||
    document.indexStatus === "excluded" ||
    !collection ||
    collection.status !== "active"
  ) {
    return "excluded";
  }
  if (document.indexStatus === "pending") {
    if (model && (model.status === "unconfigured" || model.status === "authorization-required")) return "pendingConfiguration";
    const relevantFailure = index?.recentJobs.find(job => job.fingerprint === model?.providerFingerprint && job.status === "failed");
    if (relevantFailure && !index?.jobs.queued && !index?.jobs.dispatched) return "updateFailed";
    return "pending";
  }
  if (!indexMatchesModel(index, model)) return "indexedNotRetrievable";
  return "retrievable";
}

export function statusFilterMatches(
  status: DocumentDisplayStatus,
  filter: "all" | AtlasDocumentIndexStatus,
): boolean {
  if (filter === "all") return true;
  if (filter === "indexed") {
    return status === "retrievable" || status === "indexedNotRetrievable";
  }
  if (filter === "pending") return status === "pending" || status === "pendingConfiguration" || status === "updateFailed";
  return status === "excluded";
}
