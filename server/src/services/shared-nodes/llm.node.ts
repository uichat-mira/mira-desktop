import type { ModelType } from "@/db/schema.js";
import { llmService } from "@/services/llm.service.js";
import type { NormalizedChatMessage } from "@/services/provider-proxy.message-protocol.js";
import type { ProviderInvocationMetadata, ProxyProviderParam } from "@/services/provider-proxy.service/types.js";

export interface LlmNodeInput {
  roleType: ModelType;
  requestedProvider?: ProxyProviderParam;
  messages: NormalizedChatMessage[];
  params?: Record<string, unknown>;
  operation?: "chat" | "task-chat";
}

const resolveOperation = (input: Pick<LlmNodeInput, "operation" | "roleType">) =>
  input.operation ?? (input.roleType === "task" ? "task-chat" : "chat");

const resolveProvider = (requestedProvider?: ProxyProviderParam) =>
  requestedProvider ?? "default";

const describeInvocation = (
  input: LlmNodeInput,
): ProviderInvocationMetadata =>
  llmService.describeTextInvocation({
    roleType: input.roleType,
    requestedProvider: resolveProvider(input.requestedProvider),
    messages: input.messages,
    operation: resolveOperation(input),
    ...(input.params ? { params: input.params } : {}),
  });

export const llmSharedNode = {
  streamText(input: LlmNodeInput) {
    return llmService.streamText({
      roleType: input.roleType,
      requestedProvider: resolveProvider(input.requestedProvider),
      messages: input.messages,
      ...(input.params ? { params: input.params } : {}),
    });
  },

  generateText(input: LlmNodeInput) {
    return llmService.generateText({
      roleType: input.roleType,
      requestedProvider: resolveProvider(input.requestedProvider),
      messages: input.messages,
      ...(input.params ? { params: input.params } : {}),
    });
  },

  describeInvocation,
};
