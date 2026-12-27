import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { readSoulDraft } from "@/persona-package";
import { limits } from "@/persona-package/archive";
import { publicManifest } from "@/persona-package/format";
import { previewRoleExport } from "@/services/role-transfer";
import { success } from "@/utils/index";
import { badRequest, routeHandler } from "@/utils/route-errors";

const soul = z.object({ soulBase64: z.string().min(1).max(4 * Math.ceil(limits.markdown / 3)) }).strict();
const label = publicManifest.pick({ packageId: true, version: true, author: true }).strict();
const selection = z.union([label, z.object({}).strict()]);
type Version = { Params: { id: string; revisionId: string } };

export function registerRoleTransferRoutes(app: FastifyInstance) {
  app.post("/roles/packages/soul", routeHandler("Failed to read SOUL.md", async request => {
    const input = soul.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid SOUL.md");
    const bytes = Buffer.from(input.data.soulBase64, "base64");
    if (bytes.toString("base64") !== input.data.soulBase64) throw badRequest("Invalid SOUL.md encoding");
    try {
      return success(readSoulDraft(bytes));
    } catch {
      throw badRequest("Expected plain UTF-8 Markdown without HTML, images or remote resources");
    }
  }));

  app.post<Version>("/roles/:id/versions/:revisionId/export", routeHandler<Version>("Failed to export persona", async request => {
    const input = selection.safeParse(request.body);
    if (!input.success) throw badRequest("Invalid package ID, version or author");
    const { id, revisionId } = request.params;
    const metadata = "packageId" in input.data ? input.data : undefined;
    return success(await previewRoleExport(request.authUser!.id, id, revisionId, metadata));
  }));
}
