import { isDeepStrictEqual } from "node:util";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hasPercentageCap, type ContextSettings } from "@ui-chat-mira/core/context-preferences";
import { getSqlite } from "@/db";
import { contextPreferencesSchema, readContextPreferences, replaceContextPreferences } from "@/db/repositories/context-preferences";
import { readPersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { threadRepository } from "@/db/repositories/thread.repository";
import { privateMemoryAudience } from "@/integrations/pi-channel/bindings";
import { resolveCatalog } from "@/language-models/model-metadata";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { threadModel } from "@/language-models/thread-model";
import { roleService } from "@/services/role.service";
import { success } from "@/utils";
import { badRequest, createRouteError, forbidden, notFound, routeHandler } from "@/utils/route-errors";

const mutation = z.object({ expected: contextPreferencesSchema, settings: contextPreferencesSchema }).strict();

function modelInfo(userId: number, threadId?: string): ContextSettings["model"] {
  const override = threadId && threadModel(threadId);
  const binding = override || agentLanguageModelBindings.get(userId).main;
  if (!binding) return null;
  const provider = languageModelProviders.list(userId).find(item => item.id === binding.providerId);
  const entry = provider?.models.find(model => model.id === binding.modelId);
  if (!entry || !provider) return null;

  // The settings projection needs metadata only, never credentials or a model call.
  const resolved = resolveCatalog({ ...provider, models: [entry] })[entry.id];
  if (!resolved) return null;
  return {
    scope: override ? "thread" : "account", provider: provider.name, name: entry.name,
    contextWindow: resolved.contextWindow, maxTokens: resolved.maxTokens,
    sources: { contextWindow: resolved.sources.contextWindow, maxTokens: resolved.sources.maxTokens },
  };
}

function view(userId: number, threadId?: string): ContextSettings {
  if (threadId !== undefined && privateMemoryAudience(userId, threadId) !== "desktop") {
    throw notFound("Desktop conversation not found");
  }
  const roleId = threadId && threadRepository.findById(threadId, userId)?.roleId;
  const roleMaxTokens = roleId ? roleService.getRoleById(roleId, userId)?.llmProfile.maxTokens : undefined;
  return {
    ...readContextPreferences(userId, threadId),
    model: modelInfo(userId, threadId),
    personaMaxTokens: readPersonaBudgetLimit(userId),
    roleMaxTokens,
  };
}

function localOwner(request: FastifyRequest) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Local context settings only");
  return request.authUser.id;
}

type Scope = { Params: { threadId?: string } };

export function registerContextSettingsRoutes(app: FastifyInstance) {
  for (const path of ["/agent-context-settings", "/agent-context-settings/:threadId"]) {
    app.get<Scope>(path, routeHandler<Scope>("Failed to read context settings", async request => {
      return success(view(localOwner(request), request.params.threadId));
    }));
    app.put<Scope>(path, routeHandler<Scope>("Failed to update context settings", async request => {
      const userId = localOwner(request);
      const { threadId } = request.params;
      const layer = threadId === undefined ? "account" : "thread";
      const parsed = mutation.safeParse(request.body);
      if (!parsed.success) throw badRequest("Invalid context preferences");
      const { expected, settings } = parsed.data;
      return getSqlite().transaction(() => {
        const current = view(userId, threadId);
        if (!isDeepStrictEqual(expected, current[layer])) throw createRouteError({
          statusCode: 409, code: "CONTEXT_SETTINGS_CHANGED", message: "Reload context settings before saving.",
        });
        if (!current.model?.contextWindow && hasPercentageCap(settings)) throw badRequest("Set a model window first.");
        replaceContextPreferences(userId, threadId, settings);
        return success({ ...current, [layer]: settings });
      }).immediate();
    }));
  }
}
