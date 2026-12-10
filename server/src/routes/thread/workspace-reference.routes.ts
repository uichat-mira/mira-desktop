import type { FastifyInstance } from "fastify";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { resolveWorkspaceReference } from "@/services/workspace-reference.service.js";
import { success } from "@/utils/index.js";
import { forbidden, routeHandler } from "@/utils/route-errors.js";

export async function registerWorkspaceReferenceRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string; messageId: string }; Querystring: { href: string } }>(
    "/threads/:id/messages/:messageId/workspace-reference",
    { schema: {
      tags: ["Threads"],
      summary: "Resolve an explicitly referenced file or directory in the original native workspace",
      security: [{ bearerAuth: [] }],
      params: {type: "object", required: ["id","messageId"], properties: {
        id: {type: "string", minLength: 1, maxLength: 128},
        messageId: {type: "string", minLength: 1, maxLength: 128},
      }},
      querystring: {type: "object", required: ["href"], additionalProperties: false, properties: {
        href: {type: "string", minLength: 1, maxLength: 8192},
      }},
    }},
    routeHandler("Failed to resolve workspace reference", async request => {
      const token = request.headers.authorization;
      // Reuse the existing password-local login identity proof, not Browser
      // authority. Remote pairing and Cloud grants do not acquire file access.
      if (request.remoteDevice || request.cloudRemoteCaller ||
          !token?.startsWith("Bearer ") || !verifyLocalBrowserProfileToken(token.slice(7)))
        throw forbidden("Workspace references require a current local desktop login");
      return success(await resolveWorkspaceReference({
        userId: request.authUser!.id,
        threadId: request.params.id, messageId: request.params.messageId, href: request.query.href,
      }));
    }),
  );
}
