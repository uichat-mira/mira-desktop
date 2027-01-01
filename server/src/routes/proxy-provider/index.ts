import type { FastifyPluginAsync } from "fastify";
import { registerProxyProviderChatRoutes } from "./chat.routes.js";

const proxyProviderRoute: FastifyPluginAsync = async (app) => {
  await registerProxyProviderChatRoutes(app);
};

export default proxyProviderRoute;

