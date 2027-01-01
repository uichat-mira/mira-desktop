import type { SandboxProfile, ToolDefinition } from "../../tools/core/definitions.js";
import type { HarnessTurnSource } from "../shared/types.js";

export type HarnessExposureSource = HarnessTurnSource;

export interface HarnessExposurePolicyInput {
  source: HarnessExposureSource;
  editFacade?: import("../edit-facade.js").WorkspaceEditFacade;
  query?: string;
  /** Server-owned native Agent admission; never a client request option. */
  nativeAgent?: boolean;
  /** A dedicated conversation workspace, without the account owner's authority. */
  sharedWorkspace?: boolean;
  allowExternal?: boolean;
  allowedExternalToolIds?: string[];
  sandboxProfiles?: Partial<Record<SandboxProfile, boolean>>;
}

export interface HarnessExposureDecision {
  exposedToolIds: string[];
  exposedDefinitions: ToolDefinition[];
  reason: string[];
  visibleDefinitions: ToolDefinition[];
  blockedCapabilityIds: string[];
  reasons: string[];
  blockedCapabilityReasons: Record<string, string>;
}

export type HarnessToolExposureResult = HarnessExposureDecision;
