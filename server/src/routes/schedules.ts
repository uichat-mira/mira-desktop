import type { ScheduleHost } from "@/schedules/host";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { getSqlite } from "@/db";
import { requireAuth, verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { success } from "@/utils/index";
import { badRequest, forbidden, routeHandler } from "@/utils/route-errors";

const requestId = z.string().trim().min(1).max(128);
const identity = z.object({ id: z.string().uuid() });
const revision = z.object({ version: z.number().int().positive() }).strict();

function input<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw badRequest("Invalid schedule input", { errors: parsed.error.issues });
  return parsed.data;
}
function localOwner(request: FastifyRequest) {
  const token = request.headers.authorization;
  if (
    request.remoteDevice ||
    request.cloudRemoteCaller ||
    !token?.startsWith("Bearer ") ||
    !verifyLocalBrowserProfileToken(token.slice(7))
  ) {
    throw forbidden("Schedules require a local desktop login");
  }
  return request.authUser!.id;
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
  app.get(
    "/schedules",
    routeHandler("List schedules", async (req) => {
      const { repo } = await management();
      return success(repo.list(localOwner(req)));
    }),
  );
  app.get(
    "/schedules/results",
    routeHandler("List recent schedule results", async (req) => {
      const owner = localOwner(req);
      const { recentScheduleResults } = await import("@/schedules/outcome");
      return success({ results: await recentScheduleResults(owner) });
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
      const { definitionSchema, validateSource, preview } = await management();
      const owner = localOwner(req);
      const definition = input(definitionSchema, req.body);
      await validateSource(owner, definition);
      return success({ definition, upcoming: preview(definition, Date.now()) });
    }),
  );
  app.post(
    "/schedules",
    routeHandler("Create schedule", async (req) => {
      const { repo, definitionSchema, validateSource } = await management();
      const owner = localOwner(req);
      const body = input(z.object({ requestId, definition: definitionSchema }).strict(), req.body);
      const key = await validateSource(owner, body.definition);
      return changed(repo.create(localOwner(req), body.requestId, body.definition, Date.now(), key));
    }),
  );
  app.put(
    "/schedules/:id",
    routeHandler("Edit schedule", async (req) => {
      const { repo, definitionSchema, validateSource } = await management();
      const owner = localOwner(req);
      const { id } = input(identity, req.params);
      const body = input(revision.extend({ definition: definitionSchema }), req.body);
      repo.get(owner, id);
      const key = await validateSource(owner, body.definition);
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
