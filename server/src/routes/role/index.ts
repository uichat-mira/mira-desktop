import type { FastifyPluginAsync } from "fastify";
import { requireAuth } from "@/db/auth.db.js";
import { forbidden } from "@/utils/route-errors";
import { registerRoleInstallationRoutes } from "./installation.routes.js";
import { registerRoleLifecycleRoutes } from "./lifecycle.routes.js";
import { registerRolePreferences } from "./preferences.routes.js";
import { registerRolePreviewRoutes } from "./preview.routes.js";
import { registerRoleSelectionRoutes } from "./selection.routes.js";
import { registerRoleTransferRoutes } from "./transfer.routes.js";
import { registerRoleRoutes } from "./roles.routes.js";

const roleRoute: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", requireAuth);
  await registerRoleRoutes(app);
  registerRolePreferences(app);
  await app.register(async local => {
    local.addHook("preHandler", async request => {
      if (!request.authUser || request.remoteDevice || request.cloudRemoteCaller) {
        throw forbidden("Role management requires local login");
      }
    });
    registerRoleInstallationRoutes(local);
    registerRoleLifecycleRoutes(local);
    registerRoleSelectionRoutes(local);
    registerRolePreviewRoutes(local);
    registerRoleTransferRoutes(local);
  });
};

export default roleRoute;
