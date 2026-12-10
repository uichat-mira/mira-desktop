import type {
  ToolInvocation,
  ToolTrace,
  ToolInvocationEvent,
  ToolContentBlock,
} from "../tools/core/definitions.js";
import {
  claimInvocationApproval,
  clearInvocations,
  executeInvocation,
  finalizeClaimedInvocationApproval,
  getInvocation,
  getInvocationTraceRecord,
  getInvocationWorkspaceSnapshot,
  listInvocationEvents,
  resolveInvocationApproval,
  type ExecuteInvocationInput,
} from "../tools/core/invocations.js";
import { mcpBadRequest, mcpNotFound } from "../tools/core/errors.js";
import {
  beginToolLabBrowserApprovalResume,
  isToolLabBrowserTool,
  settleToolLabBrowserApprovalRejection,
} from "../tools/tool-lab-browser-runs.js";
import { createInvocationInputHash } from "../agent/approval-fingerprint.js";
import {
  createHarnessEnvironmentSnapshot,
  getHarnessEnvironmentSnapshot,
} from "./environment.js";
import {
  HARNESS_LLM_RESULT_CHAR_LIMIT,
  projectHarnessResultForLlm,
  projectHarnessContentForLlm,
  projectHarnessTextOnlyContent,
  type HarnessLlmContent,
} from "./llm-content.js";
import { runWithWorkspaceRootOverride } from "../tools/workspace.js";

export type HarnessInvocationRecord = ToolInvocation & {
  llmContent?: HarnessLlmContent;
  /** Tool-reported failure is distinct from the transport/invocation lifecycle. */
  toolIsError?: true;
};

const modelContentByInvocation = new WeakMap<ToolInvocation, HarnessLlmContent>();

export const executeHarnessInvocation = async (
  input: ExecuteInvocationInput,
): Promise<HarnessInvocationRecord> => {
  let modelContent: ToolContentBlock[] | undefined;
  let toolIsError = false;
  const environment = input.environment ?? getHarnessEnvironmentSnapshot();
  const execute = () =>
    executeInvocation({
      ...input,
      environment,
      onResultContent: (content, isError) => {
        modelContent = content;
        toolIsError = isError;
      },
    });
  const record = environment.workspace.rootPath
    ? await runWithWorkspaceRootOverride(environment.workspace.rootPath, execute)
    : await execute();

  if (record.status !== "completed") {
    return record;
  }

  // Keep the actual failure visible to text-only consumers, within the same
  // result budget. Image-only failures must not look like successful images.
  const errorPrefix = "toolOutcome=error\n";
  const textBudget = HARNESS_LLM_RESULT_CHAR_LIMIT - (toolIsError ? errorPrefix.length : 0);
  const projected =
    projectHarnessContentForLlm(modelContent, textBudget) ??
    projectHarnessResultForLlm(record.result, textBudget) ??
    (toolIsError
      ? projectHarnessResultForLlm("Tool returned an error outcome without content.", textBudget)
      : undefined);
  let llmContent = projected;
  if (projected && toolIsError) {
    const first = projected.blocks[0];
    const text = first?.type === "text"
      ? first.text
      : "Tool returned an error outcome without text content.";
    const errorText = errorPrefix + text;
    llmContent = {
      ...projected,
      blocks: [{ type: "text", text: errorText }, ...(first?.type === "text" ? projected.blocks.slice(1) : projected.blocks)],
      includedCharCount: errorText.length,
      originalCharCount: Math.max(projected.originalCharCount, text.length) + errorPrefix.length,
    };
  }
  if (llmContent) {
    modelContentByInvocation.set(record, llmContent);
  }
  const serializableLlmContent = projectHarnessTextOnlyContent(llmContent);
  return serializableLlmContent || toolIsError
    ? { ...record, ...(serializableLlmContent ? {llmContent: serializableLlmContent} : {}), ...(toolIsError ? {toolIsError: true as const} : {}) }
    : record;
};

export const resolveHarnessInvocationApproval = async (input: {
  invocationId: string;
  decision: "approved" | "rejected";
  toolId: string;
  args?: Record<string, unknown>;
  userId?: number;
}) => {
  const original = getInvocation(input.invocationId);
  if (!original) {
    throw mcpNotFound("Tool invocation was not found");
  }
  if (
    typeof original.userId === "number" &&
    original.userId !== input.userId
  ) {
    throw mcpNotFound("Tool invocation was not found");
  }
  if (original.status !== "awaiting_approval") {
    throw mcpBadRequest("Tool invocation is not awaiting approval");
  }
  if (original.toolId !== input.toolId) {
    throw mcpBadRequest("Tool approval does not match the original tool");
  }

  const isBrowserLab = isToolLabBrowserTool(original.toolId);

  if (input.decision === "rejected") {
    if (isBrowserLab) {
      settleToolLabBrowserApprovalRejection({
        threadId: original.threadId,
        userId: original.userId,
      });
    }
    return {
      originalInvocation: resolveInvocationApproval({
        invocationId: input.invocationId,
        decision: "rejected",
        reason: "Rejected from Tool Lab",
      }),
      resumedInvocation: null,
    };
  }

  const args = input.args ?? {};
  const inputHash = createInvocationInputHash(args);
  const originalWorkspace = getInvocationWorkspaceSnapshot(original.id);
  if (!originalWorkspace) {
    throw mcpBadRequest(
      "Tool invocation workspace snapshot is unavailable",
    );
  }
  if (!original.inputHash || original.inputHash !== inputHash) {
    throw mcpBadRequest(
      "Tool approval does not match the original invocation arguments",
    );
  }

  let browserStep:
    | ReturnType<typeof beginToolLabBrowserApprovalResume>
    | undefined;
  try {
    if (isBrowserLab) {
      // The pending Browser Lab step must still belong to a live run owned by
      // the same user; consume that pending marker before claiming the approval.
      browserStep = beginToolLabBrowserApprovalResume({
        toolId: original.toolId,
        threadId: original.threadId,
        userId: original.userId,
      });
    }
    claimInvocationApproval({
      invocationId: input.invocationId,
      userId: input.userId,
      reason: "Approved from Tool Lab",
    });
  } catch (error) {
    browserStep?.release();
    throw error;
  }

  const resumedToolId = original.toolId;
  // Browser Lab resumes the frozen server-side invocation, never client args,
  // so the approved navigate cannot drift to another URL or session. Clone it
  // because browser tools add their own sessionId onto the execution args.
  const resumedArgs = isBrowserLab
    ? structuredClone(original.args ?? {})
    : args;
  const resumedInputHash = isBrowserLab ? original.inputHash : inputHash;

  let resumed: HarnessInvocationRecord;
  try {
    resumed = await executeHarnessInvocation({
      toolId: resumedToolId,
      args: resumedArgs,
      userId: original.userId ?? input.userId,
      ...(isBrowserLab && original.threadId
        ? { threadId: original.threadId }
        : {}),
      ...(isBrowserLab && original.turnId ? { turnId: original.turnId } : {}),
      approvedInvocations: [{ toolId: resumedToolId, inputHash: resumedInputHash }],
      environment: createHarnessEnvironmentSnapshot({
        workspace: originalWorkspace,
      }),
    });
  } catch (error) {
    finalizeClaimedInvocationApproval({
      invocationId: input.invocationId,
      status: "failed",
      reason:
        error instanceof Error
          ? error.message
          : "Approved tool invocation failed.",
    });
    browserStep?.release();
    throw error;
  }
  browserStep?.release({
    pendingApproval: resumed.status === "awaiting_approval",
  });

  const originalInvocation = finalizeClaimedInvocationApproval({
    invocationId: input.invocationId,
    resolutionInvocationId: resumed.id,
    status:
      resumed.status === "completed"
        ? "completed"
        : resumed.status === "cancelled"
          ? "cancelled"
          : "failed",
    reason: resumed.error?.message,
  });

  return {
    originalInvocation,
    resumedInvocation: resumed,
  };
};

export const getHarnessInvocation = (invocationId: string) =>
  getInvocation(invocationId);

export const getHarnessInvocationModelContent = (
  invocationId: string,
): HarnessLlmContent | undefined => {
  const record = getInvocation(invocationId);
  return record ? modelContentByInvocation.get(record) : undefined;
};

export const listHarnessInvocationEvents = (
  invocationId: string,
): ToolInvocationEvent[] => listInvocationEvents(invocationId);

export const getHarnessInvocationTrace = (
  invocationId: string,
): ToolTrace | undefined => getInvocationTraceRecord(invocationId);

export const clearHarnessInvocations = () => {
  clearInvocations();
};
