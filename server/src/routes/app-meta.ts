import { probeTerminalRuntime } from "@/tools/terminal/dev-runtime-probe.js";
import { createDefaultTerminalShellProfile } from "@/harness/environment.js";
import { getWorkspaceSelection } from "@/tools/workspace.js";
import type { FastifyPluginAsync } from "fastify";
import { success, getAppMeta } from "@/utils/index.js";
import { successEnvelope } from "@/routes/schema-helpers.js";

const appMetaRoute: FastifyPluginAsync = async (app) => {
  app.get("/app/terminal-runtime", {
    schema: { tags: ["System"], operationId: "getTerminalRuntime",
      response: { 200: successEnvelope({ type: "object", additionalProperties: true }) } },
  }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return success(await probeTerminalRuntime(createDefaultTerminalShellProfile().shell, getWorkspaceSelection().rootPath));
  });

  app.get(
    "/app/meta",
    {
      schema: {
        tags: ["System"],
        summary: "Application metadata",
        operationId: "getAppMeta",
        response: {
          200: successEnvelope({
            type: "object",
            required: [
              "name",
              "version",
              "displayName",
              "author",
              "description",
              "repositoryUrl",
              "homepageUrl",
              "links",
            ],
            properties: {
              name: { type: "string" },
              version: { type: "string" },
              displayName: { type: "string" },
              author: { type: "string" },
              description: { type: "string" },
              repositoryUrl: { type: "string" },
              homepageUrl: { type: "string" },
              links: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label", "value", "href"],
                  properties: {
                    label: { type: "string" },
                    value: { type: "string" },
                    href: { type: "string" },
                  },
                },
              },
              git: {
                type: "object",
                required: ["branch", "versions"],
                properties: {
                  branch: { type: "string" },
                  versions: {
                    type: "array",
                    items: {
                      type: "object",
                      required: ["version", "commit"],
                      properties: {
                        version: { type: "string" },
                        commit: {
                          type: "object",
                          required: ["hash", "shortHash", "message", "author", "date"],
                          properties: {
                            hash: { type: "string" },
                            shortHash: { type: "string" },
                            message: { type: "string" },
                            author: { type: "string" },
                            date: { type: "string" },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          }),
        },
      },
    },
    async () => success(getAppMeta()),
  );
};

export default appMetaRoute;
