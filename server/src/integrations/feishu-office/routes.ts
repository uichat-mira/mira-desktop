import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { badRequest, forbidden, routeHandler, unauthorized } from "@/utils/route-errors";
import { success } from "@/utils/index";
import { feishuBotSettings } from "../feishu/bots";
import { createFeishuOffice } from "./service";
import { FeishuOfficeError, localOfficeCli, startDeviceLogin } from "./cli";

type Params = { Params: { id: string } };

function desktopOwner(request: FastifyRequest) {
  if (!request.authUser) throw unauthorized("Sign in on the desktop");
  if (request.remoteDevice || request.cloudRemoteCaller) throw forbidden("Channel settings require the desktop");
  return request.authUser.id;
}

export function installFeishuOffice(
  app: FastifyInstance,
  owner: (request: FastifyRequest) => number = desktopOwner,
  cli?: typeof localOfficeCli,
  login?: typeof startDeviceLogin,
  cleanup?: (grantId: string) => Promise<void>,
) {
  const office = createFeishuOffice(cli, login, cleanup);
  const route = "/integrations/pi-channel/feishu/:id/office";
  function access(request: FastifyRequest<Params>) {
    const user = owner(request);
    const token = request.headers.authorization;
    const profile = token?.startsWith("Bearer ") && verifyLocalBrowserProfileToken(token.slice(7));
    if (!profile) throw forbidden("Local desktop profile required");
    feishuBotSettings(request.params.id);
    return [user, profile, request.params.id] as const;
  }
  const failLogin = (error: unknown): never => {
    if (error instanceof FeishuOfficeError) {
      if (error.code === "denied") throw forbidden("Feishu Office grant belongs to another profile");
      throw badRequest(error.code);
    }
    throw error;
  };
  app.get<Params>(route, routeHandler<Params>("Check Feishu Office failed", async request =>
    success(office.view(...access(request)))));
  app.put<Params>(route, routeHandler<Params>("Update Feishu Office failed", async request => {
    const session = access(request);
    const input = z.object({ enabled: z.boolean(), desktop: z.boolean().optional() }).strict().safeParse(request.body);
    if (!input.success) throw badRequest("Expected Feishu Office permissions");
    try {
      return success(await office.update(...session, input.data.enabled, input.data.desktop));
    } catch (error) {
      if (error instanceof FeishuOfficeError) {
        if (error.code === "denied") throw forbidden("Feishu Office grant belongs to another profile");
        return success(office.view(...session));
      }
      throw error;
    }
  }));
  app.post<Params>(route + "/login", routeHandler<Params>("Start Feishu Office login failed", async request => {
    const session = access(request);
    try { return success(await office.startLogin(...session)); }
    catch (error) { return failLogin(error); }
  }));
  app.post<Params>(route + "/login/poll", routeHandler<Params>("Poll Feishu Office login failed", async request => {
    const [user, profile, id] = access(request);
    const input = z.object({ flowId: z.string().uuid() }).strict().safeParse(request.body);
    if (!input.success) throw badRequest("Expected a Feishu Office login flowId");
    return success(office.pollLogin(user, id, input.data.flowId, profile));
  }));
  app.post<Params>(route + "/login/cancel", routeHandler<Params>("Cancel Feishu Office login failed", async request => {
    const [user, profile, id] = access(request);
    const input = z.object({ flowId: z.string().uuid().optional() }).strict().safeParse(request.body ?? {});
    if (!input.success) throw badRequest("Expected a Feishu Office login flowId");
    return success(office.cancelLogin(user, id, input.data.flowId, profile));
  }));
  app.post<Params>(route + "/revoke", routeHandler<Params>("Revoke Feishu Office failed", async request => {
    const session = access(request);
    try {
      return success(await office.update(...session, false));
    } catch (error) {
      if (error instanceof FeishuOfficeError && error.code === "denied") {
        throw forbidden("Feishu Office grant belongs to another profile");
      }
      throw error;
    }
  }));
  // Startup reconnect never closes the shared office runtime or touches messaging.
  app.addHook("onReady", async () => { void office.start().catch(() => undefined); });
  app.addHook("onClose", async () => { office.close(); });
  return office;
}
