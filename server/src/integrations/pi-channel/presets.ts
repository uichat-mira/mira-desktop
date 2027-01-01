import { z } from "zod";
import { getSqlite } from "@/db";
import { chatWorkspaceRepository } from "@/db/repositories";
import { agentLanguageModelBindingInputSchema } from "@/language-models/config";
import { agentLanguageModelBindings, languageModelProviders } from "@/language-models/repository";
import { setThreadModel, threadModel } from "@/language-models/thread-model";
import { threadService } from "@/services/thread.service";
import { badRequest } from "@/utils/route-errors";
import type { Address } from "./bindings";

export type Instance = Pick<Address, "channel" | "instanceId">;
export const selection = z.object({
  agent: z.literal("mira"),
  model: agentLanguageModelBindingInputSchema.shape.binding,
  workspaceId: z.string().min(1).nullable(),
}).strict();
export type Selection = z.infer<typeof selection>;

export function readDefaults(user: number, instance: Instance): Selection {
  const row = getSqlite().prepare("SELECT settings FROM pi_channel_defaults WHERE user_id=? AND channel=? AND instance_id=?")
    .get(user, instance.channel, instance.instanceId) as {settings: string} | undefined;
  return row ? selection.parse(JSON.parse(row.settings)) : {agent: "mira", model: null, workspaceId: null};
}

export function readCurrent(thread: string, workspaceId: string | null): Selection {
  return {agent: "mira", model: threadModel(thread) ?? null, workspaceId};
}

export function available(user: number, value: Selection) {
  if (value.workspaceId) {
    const workspace = chatWorkspaceRepository.findById(value.workspaceId, user);
    if (workspace?.status !== "active" || !workspace.rootPath) return false;
  }
  const model = value.model;
  return !model || languageModelProviders.list(user).some(p =>
    p.id === model.providerId && p.hasApiKey && p.models.some(m => m.id === model.modelId));
}

export function options(user: number) {
  return {
    agents: [{id: "mira", name: "Mira"}],
    main: agentLanguageModelBindings.get(user).main,
    models: languageModelProviders.list(user).filter(p => p.hasApiKey).flatMap(p =>
      p.models.map(m => ({ providerId: p.id, modelId: m.id, name: p.name + " · " + m.name }))),
    workspaces: threadService.listChatWorkspaces(user).filter(w => w.rootPath).map(({id, name}) => ({id, name})),
  };
}

export function saveDefaults(user: number, instance: Instance, value: Selection) {
  getSqlite().prepare(`INSERT INTO pi_channel_defaults(user_id,channel,instance_id,settings) VALUES(?,?,?,?)
    ON CONFLICT(user_id,channel,instance_id) DO UPDATE SET settings=excluded.settings`)
    .run(user, instance.channel, instance.instanceId, JSON.stringify(value));
}

// Called inside the same transaction as the binding. Shared conversations
// inherit the model but never the owner's workspace or personality.
export function newChannelThread(userId: number, instance: Instance, owner: boolean, title?: string) {
  const value = readDefaults(userId, instance);
  if (!owner) value.workspaceId = null;
  if (!available(userId, value)) throw badRequest("Channel preset unavailable");
  const thread = threadService.createThread({userId, title, workspaceId: value.workspaceId, modelName: value.model?.modelId});
  if (value.model) setThreadModel(thread.id, value.model);
  return thread;
}
