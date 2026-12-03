import type { ReactNode } from "react";

export type WorkbenchEntry = {
  title: string;
  description?: string;
  icon?: ReactNode;
  order?: number;
  instanceId?: string;
};

export type WorkbenchSurfaceGroupId = "auxiliary";

export type WorkbenchSurfaceOwner = {
  sessionId: string;
  instanceId: string;
};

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
  owner: WorkbenchSurfaceOwner;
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

// Edge-triggered Workbench lifetime/presentation events. Runtime mutations
// commit state first; surface-disposed is terminal for an owner. Session
// deactivate/activate retains its SurfaceInstances and never implies disposal.
export type WorkbenchLifecycleEvent =
  | {
      type: "session-activated";
      sessionId: string;
    }
  | {
      type: "session-deactivated";
      sessionId: string;
    }
  | {
      type: "session-migrated";
      fromSessionId: string;
      toSessionId: string;
    }
  | {
      type: "surface-opened";
      owner: WorkbenchSurfaceOwner;
      definitionId: string;
      nativeSurface: boolean;
      resourceAddress: string | null;
    }
  | {
      type: "surface-activated" | "surface-deactivated";
      owner: WorkbenchSurfaceOwner;
    }
  | {
      type: "group-shown" | "group-hidden";
      sessionId: string;
      groupId: WorkbenchSurfaceGroupId;
    }
  | {
      type: "surface-disposed";
      owner: WorkbenchSurfaceOwner;
      definitionId: string;
      cause:
        | "close"
        | "session-reset"
        | "session-discard"
        | "definition-unregister"
        | "runtime-dispose";
    };

export type WorkbenchLifecycleListener = (
  event: WorkbenchLifecycleEvent,
) => void;

export type WorkbenchRuntimeState = {
  registeredDefinitionIds: string[];
  activeSessionId: string;
  instances: Record<string, WorkbenchSurfaceInstance>;
  auxiliaryGroup: WorkbenchSurfaceGroup;
  auxiliaryVisible: boolean;
  auxiliaryWidthPx: number;
};
