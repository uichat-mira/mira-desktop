import type { ToolImplementation } from "../core/definitions";
import type { ImageGenerationService } from "@/image-generation/core/service";
import { microAppProviderConfigsRepository } from "@/db/repositories/micro-app-provider-configs.repository";
import { threadRepository } from "@/db/repositories/thread.repository";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { chatMediaRepository } from "@/db/repositories/chat-media.repository";
import { chatMediaService } from "@/services/chat-media.service";
import type { HarnessToolRuntimeReadiness } from "@/harness/runtime-readiness";

export function imageReadiness(): HarnessToolRuntimeReadiness {
  try {
    const c = microAppProviderConfigsRepository.get("image_generation");
    if (c && !c.enabled) return {state:"unavailable", code:"image_disabled", reason:"Image generation is disabled."};
    if (c?.kind === "openai-compatible" && c.modelId.trim() && c.apiKey.trim()) {
      const url = new URL(c.baseUrl);
      if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash)
        return { state: "ready", reason: "OpenAI Images configuration present." };
    }
  } catch {
    return { state: "unavailable", reason: "Cannot validate image configuration." };
  }
  return { state: "unavailable", reason: "Configure an OpenAI Images endpoint, key and model." };
}

export function allowsImages(threadId: string, userId: number) {
  const thread = threadRepository.findById(threadId, userId);
  return !!thread?.imageEnabled && !thread.roleId && !thread.knowledgeBaseId;
}

export function createImageTool(service: Pick<ImageGenerationService, "createGeneration">): ToolImplementation {
  // The chat media slot holds one image per assistant message.
  const pending = new Set<string>();
  return {
    definition: {
      id: "generate_image", title: "Generate Image", domain: "image_generation",
      source: "internal", mode: "sync", tags: ["image", "generation"],
      description: "Generate one original image from text when requested. Sends the prompt to the configured image provider and may incur charges. One image per reply. The image appears directly in chat. Do not retry automatically.",
      inputSchema: { type: "object", required: ["prompt"], additionalProperties: false,
        properties: { prompt: { type: "string", minLength: 1 } } },
      behavior: { readOnly: false, destructive: false, idempotent: false, openWorld: true },
      capabilities: { sideEffect: "network", networkAccess: true, requiresApproval: true, longRunning: true },
    },
    async execute({ args, threadId, turnId, userId, signal }) {
      const run = turnId && agentRunRepository.get(turnId);
      if (!run || !threadId || userId === undefined || run.threadId !== threadId || run.userId !== userId ||
          run.status !== "running" || !run.assistantMessageId || !allowsImages(threadId, userId) || imageReadiness().state !== "ready")
        throw Error("Image generation unavailable for this conversation.");
      const messageId = run.assistantMessageId;
      if (pending.has(messageId) || chatMediaRepository.listByMessageIds([messageId]).some(m => m.mediaType === "image"))
        throw Error("This reply already has an image request.");
      if (typeof args.prompt !== "string" || !args.prompt.trim()) throw Error("Image prompt required.");
      signal.throwIfAborted();
      pending.add(messageId);
      try {
        const job = await service.createGeneration({ providerId: "openai_images", prompt: args.prompt.trim(), count: 1 });
        const image = job.artifacts[0];
        if (job.status !== "succeeded" || !image?.localPath) throw Error("Image generation failed: " + (job.error?.code ?? job.status));
        await chatMediaService.attach({ threadId, messageId, taskId: job.id, mediaType: "image", absolutePath: image.localPath, mimeType: image.mimeType });
        return { content: [{ type: "text", text: "Image attached to this reply." }], structuredContent: { jobId: job.id } };
      } finally { pending.delete(messageId); }
    },
  };
}
