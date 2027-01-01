import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  rolePreferencesService, type InteractionPreferences,
} from "@/services/role-preferences.service";
import { readGeneralInstructions, saveGeneralInstructions } from "@/db/repositories/general-instructions";
import { readPersonaBudgetLimit, savePersonaBudgetLimit } from "@/db/repositories/persona-budget";
import { success } from "@/utils/index.js";
import { badRequest, createRouteError, forbidden, notFound, routeHandler } from "@/utils/route-errors.js";

const path = "/roles/:id/preferences";
const reset = z.object({ expectedRevision: z.number().int().nonnegative().safe() }).strict();
const edit = reset.extend({ changes: z.record(z.string(), z.unknown()) });
type Params = { Params: { id: string } };

function localOwner(request: FastifyRequest) {
  if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) {
    throw forbidden("Role preferences require local login");
  }
  return request.authUser.id;
}

function report(result: InteractionPreferences | null) {
  if (!result) throw notFound("Role not found");
  return success(result);
}

export function registerRolePreferences(app: FastifyInstance) {
  const general = "/general-instructions";
  const instructionEdit = reset.extend({ text: z.string().trim().max(500).refine(text => !text.includes("\0")) });
  app.get(general, routeHandler("Failed to read general instructions", async request =>
    success(readGeneralInstructions(localOwner(request))),
  ));
  app.patch(general, routeHandler("Failed to save general instructions", async request => {
    const userId = localOwner(request);
    const input = instructionEdit.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid general instructions");
    const result = saveGeneralInstructions(userId, input.data.expectedRevision, input.data.text);
    if (!result) throw createRouteError({
      statusCode: 409, code: "GENERAL_INSTRUCTIONS_CONFLICT", message: "General instructions changed",
    });
    return success(result);
  }));

  const budget = "/roles/persona-budget";
  const budgetEdit = z.object({ maxTokens: z.number().int().positive().safe().nullable() }).strict();
  app.get(budget, routeHandler("Failed to read persona budget", async request =>
    success({ maxTokens: readPersonaBudgetLimit(localOwner(request)) }),
  ));
  app.put(budget, routeHandler("Failed to save persona budget", async request => {
    const userId = localOwner(request);
    const input = budgetEdit.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona budget");
    savePersonaBudgetLimit(userId, input.data.maxTokens);
    return success(input.data);
  }));

  app.get<Params>(path, routeHandler<Params>("Failed to read role preferences", async request =>
    report(rolePreferencesService.get(request.params.id, localOwner(request))),
  ));

  app.patch<Params>(path, routeHandler<Params>("Failed to save role preferences", async request => {
    const userId = localOwner(request);
    const input = edit.safeParse(request.body);
    if (!input.success || !Object.keys(input.data.changes).length) throw badRequest("Invalid edit");
    const { expectedRevision, changes } = input.data;
    return report(rolePreferencesService.update(request.params.id, userId, expectedRevision, changes));
  }));

  app.post<Params>(path + "/reset", routeHandler<Params>("Failed to reset role preferences", async request => {
    const userId = localOwner(request);
    const input = reset.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid reset");
    return report(rolePreferencesService.reset(request.params.id, userId, input.data.expectedRevision));
  }));
}
