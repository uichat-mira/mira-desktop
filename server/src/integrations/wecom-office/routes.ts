import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { badRequest, forbidden, routeHandler } from "@/utils/route-errors";
import { success } from "@/utils/index";
import { createOffice } from "./service";
import { OfficeError, type localOfficeCli } from "./cli";

type Params = {Params:{id:string}};
export function installOffice(app:FastifyInstance, owner:(request:FastifyRequest)=>number, cli?:typeof localOfficeCli) {
  const office = createOffice(cli);
  const route = "/integrations/pi-channel/wecom/:id/office";
  function access(request: FastifyRequest<Params>) {
    const user = owner(request);
    const token = request.headers.authorization;
    const profile = token?.startsWith("Bearer ") && verifyLocalBrowserProfileToken(token.slice(7));
    if (!profile) throw forbidden("Local desktop profile required");
    return [user,profile,request.params.id] as const;
  }
  app.get<Params>(route, routeHandler<Params>("Check WeCom Office failed", async request =>
    success(office.view(...access(request)))));
  app.put<Params>(route, routeHandler<Params>("Update WeCom Office failed", async request => {
    const session = access(request);
    const input = z.object({enabled:z.boolean(),desktop:z.boolean().optional()}).strict().safeParse(request.body);
    if (!input.success) throw badRequest("Expected WeCom Office permissions");
    try { return success(await office.update(...session,input.data.enabled,input.data.desktop)); }
    catch (error) {
      if (error instanceof OfficeError) return success({state:error.code,enabled:false,tools:[]});
      throw error;
    }
  }));
  app.addHook("onReady", async () => { void office.start().catch(()=>office.close()); });
  app.addHook("onClose", async () => office.close());
  return office.invalidate;
}
