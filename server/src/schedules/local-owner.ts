import type { FastifyRequest } from "fastify";
import { verifyLocalBrowserProfileToken } from "@/db/auth.db";
import { forbidden } from "@/utils/route-errors";

export function localScheduleUser(request: FastifyRequest) {
  const token = request.headers.authorization;
  if (
    request.remoteDevice ||
    request.cloudRemoteCaller ||
    !token?.startsWith("Bearer ") ||
    !verifyLocalBrowserProfileToken(token.slice(7))
  ) return;
  return request.authUser!.id;
}

export function localOwner(request: FastifyRequest) {
  const owner = localScheduleUser(request);
  if (owner === undefined) throw forbidden("Schedules require a local desktop login");
  return owner;
}
