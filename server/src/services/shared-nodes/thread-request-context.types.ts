import type { MemoryScope } from "@/memory/memory-access.js";

export type RequestContextThread = {
  id?: string;
  roleId: string | null;
  knowledgeBaseId?: string | null;
  contextSummary: string | null;
  contextSummaryUpdatedAt: string | null;
  memoryScope?: MemoryScope;
  memoryQuestion?: string;
  memoryContext?: string | null;
  memoryContextUpdatedAt?: string | null;
  executionEnvironment?: {
    platform: NodeJS.Platform;
    shellFamily: "powershell" | "cmd" | "posix";
    shellExecutable: string;
    workspaceRoot: string | null;
    cwd: string | null;
    availableTools: string[];
  } | null;
};

export type RequestContextMessage = {
  role: "system";
  content: string;
  requestContextScope?: "agent-execution";
  memoryProjection?: "memory" | "summary";
};

export type RequestContextExecutionNode = {
  nodeId: string;
  nodeType: "context" | "memory";
  phase: "start" | "done" | "error";
  label: string;
  summary?: string;
  details?: Record<string, unknown>;
};

export type RequestContextResolver = (input: {
  thread: RequestContextThread;
  userId: number;
}) => {
  message: RequestContextMessage | null;
  executionNode?: RequestContextExecutionNode | null;
} | null;
