import type { FastifyPluginAsync } from "fastify";
import { requireAuth } from "@/db/auth.db.js";
import { registerRolePreferences } from "./preferences.routes.js";
import { registerRoleRoutes } from "./roles.routes.js";

const roleRoute: FastifyPluginAsync = async (app) => {
  app.addHook("preHandler", requireAuth);
  await registerRoleRoutes(app);
  registerRolePreferences(app);
};

export default roleRoute;
