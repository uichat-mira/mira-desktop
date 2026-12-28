import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { builtinPersonas } from "@/persona-package/builtins";
import { limits } from "@/persona-package/archive";
import {
  confirmRoleInstallation, previewRoleInstallation, readInstalledPackage,
} from "@/services/role-installation";
import { success } from "@/utils/index.js";
import { badRequest, forbidden, routeHandler } from "@/utils/route-errors.js";

type PackageParams = { Params: { id: string; revisionId: string } };
const maxBase64 = 4 * Math.ceil(limits.archive / 3);
const preview = z.object({
  archiveBase64: z.string().min(1).max(maxBase64),
  target: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("install") }).strict(),
    z.object({
      kind: z.literal("update"),
      personaId: z.string().min(1).max(128),
      expectedGeneration: z.number().int().positive().safe(),
    }).strict(),
  ]),
}).strict();

const confirm = preview.extend({
  confirmed: z.literal(true),
  previewId: z.string().uuid(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

function actor(request: FastifyRequest) {
  const auth = request.headers.authorization;
  if (!request.authUser || !auth) {
    throw forbidden("Local login required");
  }
  return { userId: request.authUser.id, session: createHash("sha256").update(auth).digest("hex") };
}

function archive(text: string) {
  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") !== text) throw badRequest("Invalid archive encoding");
  return bytes;
}

export function registerRoleInstallationRoutes(app: FastifyInstance) {
  app.get("/roles/packages/builtins", routeHandler("Failed to load built-in personas", async request => {
    actor(request);
    return success(await builtinPersonas());
  }));

  const options = { bodyLimit: maxBase64 + 1024 };
  app.post("/roles/packages/preview", options, routeHandler("Failed to preview persona package", async request => {
    const owner = actor(request);
    const input = preview.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona package preview");
    return success(await previewRoleInstallation(owner, input.data.target, archive(input.data.archiveBase64)));
  }));

  app.post("/roles/packages/confirm", options, routeHandler("Failed to install persona package", async request => {
    const owner = actor(request);
    const input = confirm.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid persona package confirmation");
    const { target, archiveBase64, ...consent } = input.data;
    return success(await confirmRoleInstallation(owner, target, archive(archiveBase64), consent));
  }));

  app.get<PackageParams>(
    "/roles/:id/versions/:revisionId/package",
    routeHandler<PackageParams>("Failed to read installed persona package", async request => {
      const { id, revisionId } = request.params;
      return success(readInstalledPackage(actor(request).userId, id, revisionId));
    }),
  );
}
