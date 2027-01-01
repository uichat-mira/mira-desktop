import type { FastifyReply } from "fastify";

export const prepareEventStreamReply = (reply: FastifyReply): void => {
  reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
  reply.raw.setHeader("Connection", "keep-alive");
  reply.type("text/event-stream; charset=utf-8");
};
