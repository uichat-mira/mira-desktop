import {
  lazyStream,
  type Api,
  type AssistantMessageEventStream,
  type Model,
  type Models,
  type ModelsRequestTransforms,
} from "pi-ai-durable";
import type { ModelRef } from "@earendil-works/pi-durable";
import { assertScheduleAuthority } from "@/schedules/authority";
import { isAgentRunCancellationRequested } from "../run-control";
import { agentRunStore } from "../run-store";
import type { DurableHostContext } from "./host-context";

export type CurrentModel = () => { models: Models; model: ModelRef };

// Pi records thrown generation-hook errors as diagnostics and continues.
// Enforce authorization on the actual Models boundary, including summary
// requests, retries, and deferred responses. Ordinary Runs keep their Models.
export function scheduledModels(state: DurableHostContext, models: Models, resolveCurrent?: CurrentModel): Models {
  const source = state.scheduleSource;
  if (!source) return models;

  const authorize = async (model: Model<Api>) => {
    try {
      await assertScheduleAuthority(source, state.runId, undefined, state.workspaceRoot);
      const run = agentRunStore.get(state.runId);
      if (run?.status !== "running" || isAgentRunCancellationRequested(state.runId, state.runControlLeaseId))
        throw Error();
      // The provider ID binds the owner, connection and model settings.
      // Resolve credentials afresh, without writing them to the Run.
      const live = resolveCurrent?.();
      if (live && (live.model.provider !== model.provider || live.model.modelId !== model.id)) throw Error();
      return live?.models ?? models;
    } catch {
      throw Error("The scheduled task or model is no longer authorized.");
    }
  };

  function guarded(
    model: Model<Api>,
    options: (ModelsRequestTransforms & { signal?: AbortSignal }) | undefined,
    start: (current: Models, guard: ModelsRequestTransforms) => AssistantMessageEventStream,
  ) {
    // lazyStream turns refusal into a native error without contacting a
    // provider. Check again after asynchronous auth, just before dispatch.
    return lazyStream(model, async () => start(await authorize(model), {
      async transformHeaders(headers) {
        const resolved = options?.transformHeaders ? await options.transformHeaders(headers) : headers;
        await authorize(model);
        return resolved;
      },
    }), undefined, options?.signal);
  }

  const scoped: Models = Object.create(models);
  scoped.stream = (model, context, options) => guarded(model, options,
    (current, guard) => current.stream(model, context, Object.assign({}, options, guard)));
  scoped.streamSimple = (model, context, options) => guarded(model, options,
    (current, guard) => current.streamSimple(model, context, { ...options, ...guard }));
  scoped.streamDeferred = (model, handle, options) => guarded(model, options,
    (current, guard) => current.streamDeferred(model, handle, { ...options, ...guard }));
  scoped.complete = (model, context, options) => scoped.stream(model, context, options).result();
  scoped.completeSimple = (model, context, options) => scoped.streamSimple(model, context, options).result();
  scoped.fetchDeferred = (model, handle, options) => scoped.streamDeferred(model, handle, options).result();
  return scoped;
}
