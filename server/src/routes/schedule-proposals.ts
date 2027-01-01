import type { FastifyPluginAsync } from "fastify";
import { verifyScheduleLogin } from "@/db/auth.db";
import type { ScheduleHost } from "@/schedules/host";
import { localOwner } from "@/schedules/local-owner";
import { success } from "@/utils/index";
import { forbidden, routeHandler } from "@/utils/route-errors";

const scheduleProposals: FastifyPluginAsync<{ scheduler?: ScheduleHost }> = async (app, { scheduler }) => {
  // No proposal information travels in model text. Resolve the exact native
  // call again for every operation, including the final explicit confirmation.
  for (const action of ["open", "preview", "confirm", "cancel"] as const) {
    app.post(
      "/schedules/proposals/" + action,
      routeHandler("Schedule proposal " + action, async (req) => {
        const owner = localOwner(req);
        const login = verifyScheduleLogin(req.headers.authorization!.slice(7));
        if (!login || login.owner !== owner)
          throw forbidden("Only the current desktop login may review a proposal");
        const { handleProposal } = await import("@/schedules/proposal");
        const data = await handleProposal(login, action, req.body);
        if (action === "confirm") void scheduler?.wake("change");
        return success(data);
      }),
    );
  }
};
export default scheduleProposals;
