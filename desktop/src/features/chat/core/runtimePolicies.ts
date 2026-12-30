import type { ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";
import type { AgentExecutionStrength } from "@/shared/api/agentExecution";
import type {
  ChatComposerAction,
  ChatMessagePresentationHints,
  ChatSendLifecyclePolicy,
  ChatThreadCreationPolicy,
  ChatThreadSelectionPolicy,
} from "@/shared/uchat/core";

// These policies centralize current desktop chat behavior without polluting
// uchat core with app-specific defaults.
export const createDesktopThreadCreationPolicy =
  (
    getCreateThreadInput?: () =>
        | {
          workspaceId?: string | null;
          roleId?: string | null;
          roleRevisionId?: string;
          agentExecutionStrength?: AgentExecutionStrength | null;
          toolApprovalThreshold?: ToolApprovalThreshold | null;
          imageEnabled?: boolean | null;
        }
      | undefined,
  ): ChatThreadCreationPolicy => ({
    buildCreateInput() {
      const createInput = getCreateThreadInput?.();
      const metadata: Record<string, unknown> = {};

      if (
        createInput &&
        (typeof createInput.workspaceId === "string" ||
          createInput.workspaceId === null)
      ) {
        metadata.workspaceId = createInput.workspaceId;
      }

      if (
        createInput &&
        Object.prototype.hasOwnProperty.call(createInput, "roleId")
      ) {
        metadata.roleId = createInput.roleId;
        if (createInput.roleId && createInput.roleRevisionId) {
          metadata.roleRevisionId = createInput.roleRevisionId;
        }
      }

      if (createInput?.agentExecutionStrength !== undefined) metadata.agentExecutionStrength = createInput.agentExecutionStrength;
      if (createInput?.toolApprovalThreshold !== undefined) metadata.toolApprovalThreshold = createInput.toolApprovalThreshold;

      if (createInput && typeof createInput.imageEnabled === "boolean") {
        metadata.imageEnabled = createInput.imageEnabled;
      }

      return Object.keys(metadata).length > 0 ? { metadata } : undefined;
    },
  });

export const desktopThreadSelectionPolicy: ChatThreadSelectionPolicy = {
  autoSelectAfterLoad: "none",
  hydrateOnSelect: true,
};

export const desktopSendLifecyclePolicy: ChatSendLifecyclePolicy = {};

const windowsAbsolutePathPattern = /^[a-zA-Z]:[\\/](?:.*)?$/;
const windowsUncPathPattern = /^\\\\[^\\\/]+[\\\/][^\\\/]+/;
const posixAbsolutePathPattern = /^\//;

export const isValidWorkspaceRootPath = (value: string, platform: string) => {
  const rootPath = value.trim();
  if (!rootPath) {
    return false;
  }

  if (platform === "darwin") {
    return posixAbsolutePathPattern.test(rootPath);
  }

  return (
    windowsAbsolutePathPattern.test(rootPath) ||
    windowsUncPathPattern.test(rootPath)
  );
};

export const createDesktopComposerActions = (): ChatComposerAction[] => [
  {
    id: "upload-image",
    kind: "attachment",
    label: "Add image or file",
    title: "Add image or file",
    accept: ".png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.txt,.md,.markdown,.csv,.tsv,.json,.jsonl,.yaml,.yml,.xml,.ini,.conf,.cfg,.env,.html,.css,.scss,.less,.log,.js,.jsx,.mjs,.cjs,.ts,.tsx,.py,.java,.kt,.go,.rs,.sh,.bash,.zsh,.ps1,.bat,.cmd,.sql,.toml,.properties,.gitignore,.npmrc,.editorconfig,.pdf,.docx,.pptx,.xlsx",
    multiple: true,
  },
  {
    id: "role-picker",
    kind: "command",
    label: "Role",
    title: "Open role picker",
  },
  {
    id: "context-budget",
    kind: "command",
    label: "Context allocation",
    title: "Adjust conversation context",
  },
  {
    id: "context-summary",
    kind: "command",
    label: "Context summary",
    title: "Open thread context summary",
  },
  {
    id: "workspace-actions",
    kind: "menu",
    label: "Workspace",
    title: "Workspace actions",
    children: [
      {
        id: "workspace-add-thread",
        kind: "command",
        label: "Add to workspace",
        title: "Add thread to workspace",
      },
      {
        id: "workspace-create",
        kind: "command",
        label: "Create workspace",
        title: "Create workspace",
      },
    ],
  },
];

export const desktopMessagePresentationHints: ChatMessagePresentationHints = {
  preferMarkdownForText: true,
};
