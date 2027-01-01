import type { ScheduleHost } from "@/schedules/host";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { getSqlite } from "@/db";
import { requireAuth } from "@/db/auth.db";
import { localOwner } from "@/schedules/local-owner";
import scheduleProposals from "./schedule-proposals";
import { success } from "@/utils/index";
import { badRequest, createRouteError, forbidden, routeHandler } from "@/utils/route-errors";

const requestId = z.string().trim().min(1).max(128);
const sourceKey = z.string().regex(/^[a-f0-9]{64}$/).optional();
const identity = z.object({ id: z.string().uuid() });
const planFilter = z.object({ planId: z.string().uuid().optional() });
const revision = z.object({ version: z.number().int().positive() }).strict();

function input<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw badRequest("Invalid schedule input", { errors: parsed.error.issues });
  return parsed.data;
}
function checkSourceKey(expected: string | undefined, actual: string | undefined) {
  if (expected !== undefined && expected !== actual)
    throw createRouteError({
      statusCode: 409,
      code: "SCHEDULE_SOURCE_CHANGED",
      message: "预览后来源文件已变更，请重新选择并确认。",
    });
}

// Keep the calendar library off the path to the first chat.
async function management() {
  const [{ ScheduleRepository }, definition] = await Promise.all([
    import("@/db/repositories/schedule.repository"),
    import("@/schedules/definition"),
  ]);
  return { repo: new ScheduleRepository(getSqlite()), ...definition };
}

const schedules: FastifyPluginAsync<{ scheduler?: ScheduleHost }> = async (app, { scheduler }) => {
  function changed<T>(plan: T) {
    void scheduler?.wake("change");
    return success(plan);
  }
  app.addHook("preHandler", requireAuth);
  await app.register(scheduleProposals, { scheduler });
  app.get(
    "/schedules",
    routeHandler("List schedules", async (req) => {
      const owner = localOwner(req);
      const { view } = input(z.object({ view: z.literal("overview").optional() }), req.query);
      const { repo } = await management();
      if (view === "overview") {
        const { scheduleOverview } = await import("@/schedules/outcome");
        return success(await scheduleOverview(owner, repo.list(owner)));
      }
      return success(repo.list(owner));
    }),
  );
  app.get(
    "/schedules/agenda",
    routeHandler("Read schedule agenda", async (req) => {
      const owner = localOwner(req);
      const instant = z.coerce.number().int().min(0).max(8640000000000000);
      const { from, to } = input(z.object({ from: instant, to: instant }).strict(), req.query);
      // Local weeks can include a clock change.
      if (to <= from || to - from > 8 * 86400_000) throw badRequest("Invalid agenda range");
      const [{ repo }, { scheduleAgenda }] = await Promise.all([management(), import("@/schedules/agenda")]);
      return success(await scheduleAgenda(repo, owner, from, to));
    }),
  );
  app.get(
    "/schedules/results",
    routeHandler("List recent schedule results", async (req) => {
      const owner = localOwner(req);
      const { planId } = input(planFilter, req.query);
      if (planId) (await management()).repo.get(owner, planId);
      const { recentScheduleResults } = await import("@/schedules/outcome");
      return success({ results: await recentScheduleResults(owner, planId) });
    }),
  );
  app.get(
    "/schedules/:id",
    routeHandler("Read schedule", async (req) => {
      const { repo } = await management();
      return success(repo.get(localOwner(req), input(identity, req.params).id));
    }),
  );
  app.get(
    "/schedules/:id/occurrences",
    routeHandler("List schedule history", async (req) => {
      const owner = localOwner(req);
      const { id } = input(identity, req.params);
      const query = input(z.object({
        limit: z.coerce.number().int().min(1).max(50).default(30),
        filter: z.enum(["all", "pending", "failed"]).default("all"),
        cursor: z.string().min(1).max(256).optional(),
      }).strict(), req.query);
      const { listScheduleHistory } = await import("@/schedules/outcome");
      return success(await listScheduleHistory(owner, id, query));
    }),
  );
  app.get(
    "/schedules/:id/occurrences/:occurrenceId",
    routeHandler("Read schedule execution", async (req) => {
      const owner = localOwner(req);
      const { id, occurrenceId } = input(identity.extend({ occurrenceId: z.string().uuid() }), req.params);
      const { readScheduleExecution } = await import("@/schedules/outcome");
      return success(await readScheduleExecution(owner, id, occurrenceId));
    }),
  );
  app.post(
    "/schedules/preview",
    routeHandler("Preview schedule", async (req) => {
      const { repo, definitionSchema, validateSource, preview } = await management();
      const owner = localOwner(req);
      const { planId } = input(planFilter, req.query);
      if (planId) repo.get(owner, planId);
      const definition = input(definitionSchema, req.body);
      const key = await validateSource(owner, definition, true);
      const upcoming = preview(definition, Date.now(), planId ? repo.slotAvailable(owner, planId) : undefined);
      return success({ definition, upcoming, ...(key && { sourceKey: key }) });
    }),
  );
  app.post(
    "/schedules",
    routeHandler("Create schedule", async (req) => {
      const { repo, definitionSchema, validateSource } = await management();
      const owner = localOwner(req);
      const body = input(z.object({ requestId, sourceKey, definition: definitionSchema }).strict(), req.body);
      const key = await validateSource(owner, body.definition, body.sourceKey !== undefined);
      checkSourceKey(body.sourceKey, key);
      return changed(repo.create(localOwner(req), body.requestId, body.definition, Date.now(), key));
    }),
  );
  app.put(
    "/schedules/:id",
    routeHandler("Edit schedule", async (req) => {
      const { repo, definitionSchema, validateSource } = await management();
      const owner = localOwner(req);
      const { id } = input(identity, req.params);
      const body = input(revision.extend({ sourceKey, definition: definitionSchema }), req.body);
      repo.get(owner, id);
      const key = await validateSource(owner, body.definition, body.sourceKey !== undefined);
      checkSourceKey(body.sourceKey, key);
      return changed(
        repo.change(localOwner(req), id, body.version, "edit", Date.now(), body.definition, key),
      );
    }),
  );
  app.post(
    "/schedules/:id/run-now",
    routeHandler("Run schedule now", async (req) => {
      const owner = localOwner(req);
      const { id } = input(identity, req.params);
      const command = input(revision.extend({ requestId }), req.body);
      const { repo } = await management();
      repo.get(owner, id);
      if (!scheduler) throw forbidden("Desktop scheduling is unavailable");
      return success(await scheduler.runNow(localOwner(req), { id, ...command }));
    }),
  );
  for (const action of ["pause", "resume", "skip", "end"] as const) {
    app.post(
      "/schedules/:id/" + action,
      routeHandler("Change schedule", async (req) => {
        const { repo, validateSource } = await management();
        const owner = localOwner(req);
        const { id } = input(identity, req.params);
        const { version } = input(revision, req.body);
        if (action === "resume") await validateSource(owner, repo.get(owner, id).definition);
        return changed(repo.change(localOwner(req), id, version, action, Date.now()));
      }),
    );
  }
};
export default schedules;
