import type { ReactNode } from "react";

export type WorkbenchEntry = {
  title: string;
  description?: string;
  icon?: ReactNode;
  order?: number;
  instanceId?: string;
};

export type WorkbenchSurfaceGroupId = "auxiliary";

export type WorkbenchSurfaceInstance = {
  id: string;
  definitionId: string;
  kind: string;
  title: string;
  // Provider-owned semantic resource/target identity. Workbench keeps this
  // opaque and never derives it from payload or instanceId.
  resourceAddress?: string;
  groupId: WorkbenchSurfaceGroupId;
  keepAlive: boolean;
  closable: boolean;
  nativeSurface: boolean;
  payload?: unknown;
};

export type WorkbenchSurfaceGroup = {
  id: WorkbenchSurfaceGroupId;
  instanceIds: string[];
  activeSurfaceId: string | null;
};

// Stable semantic read model for Thread/runtime observers. It intentionally
// omits provider payload and layout internals.
export type WorkbenchTabRecord = {
  id: string;
  kind: string;
  title: string;
  resourceAddress: string | null;
};

export type WorkbenchSessionView = {
  sessionId: string;
  activeTabId: string | null;
  tabs: WorkbenchTabRecord[];
};

export type WorkbenchSurfaceContext = {
  instance: WorkbenchSurfaceInstance;
  active: boolean;
  close: () => void;
  focus: () => void;
};

export type WorkbenchSurfaceDefinition = {
  id: string;
  kind: string;
  icon?: ReactNode;
  title:
    | string
    | ((input: { payload?: unknown; instanceId: string }) => string);
  keepAlive?: boolean;
  closable?: boolean;
  nativeSurface?: boolean;
  entry?: WorkbenchEntry;
  create: (context: WorkbenchSurfaceContext) => ReactNode;
};

export type OpenWorkbenchSurfaceOptions = {
  instanceId?: string;
  title?: string;
  resourceAddress?: string;
  payload?: unknown;
  groupId?: WorkbenchSurfaceGroupId;
};

export type WorkbenchRuntimeState = {
  registeredDefinitionIds: string[];
  activeSessionId: string;
  instances: Record<string, WorkbenchSurfaceInstance>;
  auxiliaryGroup: WorkbenchSurfaceGroup;
  auxiliaryVisible: boolean;
  auxiliaryWidthPx: number;
};
