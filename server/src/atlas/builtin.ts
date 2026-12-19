import { isDocumentSource } from "@ui-chat-mira/core/durable-events";
import type { SearchResult, ReadResponse } from "@ui-chat-mira/atlas";
import { isDeepStrictEqual } from "node:util";
import type { McpTransport, JsonRpcMessage } from "@earendil-works/pi-mcp";
import { ATLAS_MCP_CONTRACT_VERSION, ATLAS_MCP_TOOLS, AtlasError, connectAtlasMcp } from "@ui-chat-mira/atlas";
import { getSqlite } from "@/db/index.js";
import { currentLocalChatSession } from "@/services/chujie-observation.service.js";
import { BuiltinMcp } from "../mcp/builtin.js";
import type { McpReply } from "../mcp/client.js";
import type { AtlasHost } from "./host.js";
import type { AtlasModelSettings } from "./model-config.js";

async function connect(host: AtlasHost): Promise<McpTransport> {
  const endpoint = await connectAtlasMcp(host);
  return {
    start: () => endpoint.start(),
    close: () => endpoint.close(),
    send(message, options) {
      options?.signal?.throwIfAborted();
      return endpoint.send(message as Parameters<typeof endpoint.send>[0]);
    },
    onMessage(listener) {
      endpoint.onmessage = message => listener(message as JsonRpcMessage);
      return () => { endpoint.onmessage = undefined; };
    },
    onError(listener) {
      endpoint.onerror = listener;
      return () => { endpoint.onerror = undefined; };
    },
    onClose(listener) {
      endpoint.onclose = listener;
      return () => { endpoint.onclose = undefined; };
    },
  };
}

function payload(reply: McpReply) {
  const block = reply.content[0];
  if (block?.type !== "text") return;
  try {
    const data = JSON.parse(block.text);
    if (data?.contractVersion === ATLAS_MCP_CONTRACT_VERSION) return data;
  } catch { return; }
}

export function createAtlasBuiltin(host: AtlasHost, settings: AtlasModelSettings) {
  const service = new BuiltinMcp({
    id: "builtin~atlas",
    displayName: "知屿 Atlas · 本地知识库，列出集合、检索资料、按版本读取原文 / List collections, search local knowledge, read sources",
    available: () => settings.verified,
    session: () => currentLocalChatSession(),
    connect: () => connect(host),
    async check(client, tools, signal) {
      if (tools.length !== ATLAS_MCP_TOOLS.length || !ATLAS_MCP_TOOLS.every(expected =>
        tools.some(tool => tool.name === expected.name && isDeepStrictEqual(tool.inputSchema, expected.inputSchema))))
        return "protocol";
      const reply = await client.callTool("atlas_list", {}, { signal });
      const data = payload(reply);
      if (reply.isError || !data?.ok || !Array.isArray(data.collections)) return "host";
      if (!settings.view().providerFingerprint) return "model";
      if (!settings.verified) return "unverified";
      if (!data.collections.some((c: { documentCount: number }) => c.documentCount > 0)) return "empty";
      try {
        await host.access(runtime => runtime.reader.checkIndex());
      } catch (error) {
        return error instanceof AtlasError && error.code.startsWith("INDEX_") ? "index" : "host";
      }
    },
    sources(text) {
      try {
        const result = JSON.parse(text) as ReadResponse & { results?: SearchResult[]; ok: boolean };
        if (!result.ok) return [];
        const locations = result.results?.map(({ documentId, documentVersion, startOffset, endOffset }) =>
          ({ documentId, version: documentVersion, startOffset, endOffset })) ??
          (result.document ? [{ documentId: result.document.id, version: result.document.contentVersion, ...result.range }] : []);
        return locations.filter(isDocumentSource);
      } catch { return []; }
    },
    failure(reply) {
      const data = payload(reply);
      if (!reply.isError) return data?.ok === true ? undefined : "protocol";
      const code = data?.error?.code;
      if (["INVALID_ARGUMENT", "NOT_FOUND", "SCOPE_NOT_ACCESSIBLE", "SOURCE_CHANGED", "CANCELLED"].includes(code)) return;
      if (code === "EMBEDDING_FAILED" || code === "EMBEDDING_NOT_CONFIGURED") {
        settings.invalidateVerification();
        return "unverified";
      }
      return code?.startsWith("INDEX_") ? "index" : "host";
    },
  });
  const db = () => {
    const sql = getSqlite();
    sql.exec("CREATE TABLE IF NOT EXISTS atlas_agent_access (id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT NOT NULL)");
    return sql;
  };
  return {
    start() {
      host.onUnavailable = () => { void service.stop("host"); };
      host.onIndexed = () => {
        if (host.lastDriverFailure === "EMBEDDING_FAILED") {
          void service.stop("unverified");
          settings.invalidateVerification();
          return;
        }
        if (service.status === "index" || service.status === "empty") void service.check();
        // Publishing another generation under the same model must not invalidate
        // every live conversation. Only recheck if all active data disappeared.
        if (service.status === "ready") {
          void host.access(runtime => runtime.reader.listCollections().some(c => c.documentCount > 0))
            .then(hasData => {
              if (!hasData && service.status === "ready") void service.check();
            }).catch(() => {
              if (service.status === "ready") void service.stop("host");
            });
        }
      };
      settings.onVerification = () => service.check();
      const row = db().prepare("SELECT profile FROM atlas_agent_access WHERE id=1").get() as {profile: string} | undefined;
      return service.setOwner(row?.profile);
    },
    async stop() {
      host.onUnavailable = host.onIndexed = settings.onVerification = undefined;
      await service.stop();
    },
    view: (profile: string) => service.view(profile),
    async update(profile: string, enabled?: boolean) {
      if (enabled === undefined) await service.check();
      else if (enabled) {
        db().prepare("INSERT OR REPLACE INTO atlas_agent_access VALUES(1,?)").run(profile);
        await service.setOwner(profile);
      } else {
        if (db().prepare("DELETE FROM atlas_agent_access WHERE profile=?").run(profile).changes)
          await service.setOwner();
      }
      return service.view(profile);
    },
  };
}
