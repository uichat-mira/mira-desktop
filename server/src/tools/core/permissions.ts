import { assessToolRisk, coversToolRisk } from "@ui-chat-mira/core/tool-risk";
import { agentExecutionSettingsRepository } from "@/db/repositories/agent-execution-settings.repository";
import path from "node:path";
import { toolRiskAnnotations } from "./definitions.js";
import { browserSettingsRepository } from "@/db/repositories/browser-settings.repository.js";
import type {
  ToolPolicyMetadata,
  ToolExecutionEnvironment,
  ToolDefinition,
} from "./definitions.js";
import { normalizeWorkspaceRelativePathArg } from "../workspace-path-args.js";

export const describeRisk = (capabilities: ToolPolicyMetadata) => {
  if (capabilities.sideEffect === "process") {
    return "high";
  }

  if (capabilities.sideEffect === "local-write") {
    return "high";
  }

  if (capabilities.sideEffect === "network") {
    return "medium";
  }

  return "low";
};

export interface InvocationApprovalDecision {
  type: "allow" | "require_approval" | "deny";
  reason?: string;
  scope?: string;
}

export interface ApprovedInvocation {
  toolId: string;
  inputHash: string;
}

export const hasExactApprovedInvocation = (input: {
  toolId: string;
  inputHash?: string;
  approvedInvocations?: ApprovedInvocation[];
}) =>
  input.inputHash !== undefined &&
  (input.approvedInvocations?.some(
    (invocation) =>
      invocation.toolId === input.toolId &&
      invocation.inputHash === input.inputHash,
  ) ?? false);

const resolveWorkspaceRelativeTarget = (
  workspaceRoot: string,
  candidate: string,
) => {
  const normalizedCandidate = normalizeWorkspaceRelativePathArg(candidate);
  const resolved = path.resolve(
    workspaceRoot,
    normalizedCandidate.type === "reject"
      ? candidate
      : normalizedCandidate.value,
  );
  const relative = path.relative(workspaceRoot, resolved);
  return {
    resolved,
    isOutside:
      relative.startsWith("..") || path.isAbsolute(relative),
  };
};

const getWorkspaceBoundaryCandidates = (
  definition: ToolDefinition,
  args: Record<string, unknown>,
) => {
  const keys = definition.capabilities.workspaceBoundary?.argKeys ?? [];

  return keys
    .map((key) => {
      const value = args[key];
      return typeof value === "string" && value.trim()
        ? {
            key,
            value: value.trim(),
          }
        : null;
    })
    .filter((entry): entry is { key: string; value: string } => Boolean(entry));
};

// Explicit built-in capability membership; a generic domain is not a
// security boundary. Preserve the unrelated legacy WeCom decision until its
// owning refactor. Observation never expands existing account/Tab authority.
const browserReads = new Set(["chujie_look","browser_snapshot","browser_screenshot","browser_assert","browser_tabs_list","browser_wait_for","browser_attached_look"]);
const browserWrites = new Set(["chujie_act","browser_navigate","browser_click","browser_fill","browser_press_key","browser_select_option","browser_scroll","browser_tab_select","browser_attached_browse","browser_attached_act","browser_attached_transfer"]);
export const isBrowserMutationTool = (id: string) => browserWrites.has(id);
type BrowserPolicyTool = {id?: string;toolId?:string;domain?:ToolDefinition["domain"];source?:ToolDefinition["source"]};
export const evaluateBrowserPolicy = (definition:BrowserPolicyTool,userId?:number):InvocationApprovalDecision|undefined => {
  if(definition.source === "external")return undefined;
  const id=definition.id??definition.toolId??"";
  if (definition.domain !== "browser_action" && !(id==="chujie_look" && definition.domain==="read")) return undefined;
  if(id==="wecom_robot_notify")return {type:"allow"};
  if(browserReads.has(id))return {type:"allow"};
  if(!browserWrites.has(id))return undefined;
  const mode=userId===undefined?"auto":browserSettingsRepository.getApprovalModeForUser(userId);
  if(mode==="observe")return {type:"deny",reason:"Browser policy is observation-only; no page actions are allowed.",scope:"browser_action"};
  if(mode==="confirm")return {type:"require_approval",reason:"Browser policy requires confirmation for this exact action.",scope:"browser_action"};
  return {type:"allow"};
};

export const evaluateInvocationApproval = (input: {
  definition: ToolDefinition;
  args: Record<string, unknown>;
  userId?: number;
  agentThreadId?: string;
  environment?: ToolExecutionEnvironment;
  approvedInvocations?: ApprovedInvocation[];
  inputHash?: string;
}): InvocationApprovalDecision => {
  // Approval remains invocation-bound. Reusing a terminal session via
  // attachSessionId does not authorize a different command unless the exact
  // new input hash was approved too. The same rule also forces re-approval
  // when cwd, env, timeoutMs or any other reviewed argument changes.
  const isApproved = hasExactApprovedInvocation({
    toolId: input.definition.id,
    inputHash: input.inputHash,
    approvedInvocations: input.approvedInvocations,
  });

  const browser = evaluateBrowserPolicy(input.definition,input.userId);
  if(browser?.type==="deny")return browser;

  if (input.definition.capabilities.workspaceBound) {
    const workspaceRoot = input.environment?.workspace.rootPath;
    const boundaryCandidates = getWorkspaceBoundaryCandidates(
      input.definition,
      input.args,
    );
    if (workspaceRoot) {
      for (const boundaryCandidate of boundaryCandidates) {
        const target = resolveWorkspaceRelativeTarget(
          workspaceRoot,
          boundaryCandidate.value,
        );
        if (target.isOutside && !isApproved) {
          return {
            type: "require_approval",
            reason: `${input.definition.id} requests ${boundaryCandidate.key} outside the current workspace root.`,
            scope: "workspace",
          };
        }
      }
    }
  }

  if(browser) return browser.type==="require_approval" && isApproved ? {type:"allow"} : browser;
  if (input.definition.capabilities.requiresApproval && !isApproved) {
    // Only Host-owned Agent invocations may consume the saved threshold.
    // Workspace and browser restrictions above are independent contracts.
    if (input.agentThreadId && input.userId !== undefined) {
      const risk = assessToolRisk(toolRiskAnnotations(input.definition));
      const threshold = agentExecutionSettingsRepository.resolveApproval(input.userId, input.agentThreadId);
      if (coversToolRisk(threshold, risk)) return { type: "allow" };
    }
    return {
      type: "require_approval",
      reason: `${input.definition.id} requires explicit approval before execution.`,
      scope: input.definition.domain,
    };
  }

  return {
    type: "allow",
  };
};
