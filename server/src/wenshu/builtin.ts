import path from "node:path";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkWenshu, createWenshuServer } from "@ui-chat-mira/wenshu";
import { getSqlite } from "@/db/index.js";
import { currentLocalChatSession } from "@/services/chujie-observation.service.js";
import {
  getWorkspaceRoot,
  resolveWorkspaceFilePath,
} from "@/tools/workspace.js";
import { wenshuPackage } from "./skill-package.js";
import { BuiltinMcp } from "../mcp/builtin.js";
import { inMemoryTransport } from "../mcp/in-memory.js";
import { prepareRuntime, runtimePython } from "./runtime.js";

const formats = new Map([
  [
    ".docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  [
    ".xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
  [
    ".pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
]);

export function wenshuConnector(
  python: string,
  session = currentLocalChatSession,
) {
  return new BuiltinMcp(
    {
      id: wenshuPackage.id,
      displayName: "文枢 WenShu",
      description: "Word, Excel, PowerPoint and PDF in the current workspace. Create, inspect, edit, recalculate formulas, render pages and validate files. Local Python and Node.js SDKs support custom layouts and editable charts.",
      session,
      requestTimeoutMs: 125000,
      async connect() {
        const [client, peer] = InMemoryTransport.createLinkedPair();
        const server = createWenshuServer({ root: getWorkspaceRoot, python });
        await server.connect(peer);
        return inMemoryTransport(client);
      },
      async check(_client, tools, signal) {
        if (
          tools.some(
            (t) =>
              t.inputSchema.type !== "object" ||
              typeof t.annotations?.readOnlyHint !== "boolean",
          )
        )
          return "protocol";
        return checkWenshu(python, signal);
      },
      policy(tool) {
        const writes = tool.annotations?.readOnlyHint !== true;
        return {
          sideEffect: writes ? "local-write" : "none",
          requiresApproval: true,
          workspaceBound: true,
          networkAccess: false,
          longRunning: true,
          workspaceBoundary: { argKeys: ["input", "image", "output"] },
        };
      },
      failure(reply) {
        if (!reply.isError) return;
        const first = reply.content[0];
        const text = first?.type === "text" ? first.text : "";
        if (/ModuleNotFoundError|ImportError|spawn .* ENOENT/.test(text))
          return "dependencies";
      },
      deliver(context, reply) {
        const output = context.args.output;
        if (typeof output !== "string") return;
        const first = reply.content[0];
        const artifact =
          first?.type === "text" && JSON.parse(first.text).artifact;
        const ext = path.extname(output);
        if (artifact?.path !== output || !formats.has(ext))
          throw Error("Invalid document reference");
        resolveWorkspaceFilePath(output);
        context.addArtifact({
          kind:
            ext === ".xlsx" ? "table" : ext === ".png" ? "image" : "document",
          title: path.basename(output),
          mimeType: formats.get(ext),
          metadata: {
            path: output,
            bytes: artifact.bytes,
            ...(context.args.input ? { sourcePath: context.args.input } : {}),
          },
        });
      },
    },
    45000,
  );
}

export function createWenshuBuiltin(dataRoot: string) {
  const root = path.join(dataRoot, "wenshu");
  const service = wenshuConnector(runtimePython(root));
  const db = () => {
    const sql = getSqlite();
    sql.exec(
      "CREATE TABLE IF NOT EXISTS wenshu_agent_access (id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT NOT NULL)",
    );
    return sql;
  };
  let stopped = false;
  let repair: AbortController | undefined;
  const view = (profile: string) => service.view(profile);
  function refresh() {
    if (stopped || repair) return;
    const row = db()
      .prepare("SELECT profile FROM wenshu_agent_access WHERE id=1")
      .get() as { profile: string } | undefined;
    return service.setOwner(row?.profile);
  }
  return {
    start: refresh,
    view,
    async stop() {
      stopped = true;
      repair?.abort();
      await service.stop();
    },
    async update(profile: string, enabled?: boolean) {
      if (enabled)
        db()
          .prepare("INSERT OR REPLACE INTO wenshu_agent_access VALUES(1,?)")
          .run(profile);
      if (enabled === false)
        db()
          .prepare("DELETE FROM wenshu_agent_access WHERE profile=?")
          .run(profile);
      await refresh();
      return view(profile);
    },
    async install(profile: string) {
      if (stopped || repair) return view(profile);
      repair = new AbortController();
      try {
        await service.stop("installing");
        await prepareRuntime(root, repair.signal);
      } catch {
        if (!stopped) await service.stop("installFailed");
        return view(profile);
      } finally {
        repair = undefined;
      }
      await refresh();
      return view(profile);
    },
  };
}
