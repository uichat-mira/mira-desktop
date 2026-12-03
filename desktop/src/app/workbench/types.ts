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
