import { z } from "zod";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { registerBuiltinTool, type BuiltinScope } from "@/mcp/builtin";
import { normalizeDiscoveredTools, projectTool, toolResult } from "@/mcp/client";
import type { ToolInvocationContext } from "@/tools/core/definitions";
import { liveBinding } from "../pi-channel/bindings";
import { botCall, buildBotCommand, searchCatalog } from "./bot-catalog";
import { botId } from "./bot-identity";
import { FeishuOfficeError, openBotCli, type Data } from "./cli";
import { boundOfficeResult } from "./result-budget";
import { claimOfficeWrite, type OfficeWriteClaim } from "./write-claim";

const source = { id: botId, displayName: "飞书机器人 Feishu Bot" };
const summary = "用当前飞书应用身份操作云文档、多维表格、日历、任务等。先用 feishu_bot_search 查找方法和参数。群聊和私聊均可用，无需个人 OAuth。";
const search = z.object({
  query: z.string().max(180).optional(), method: z.string().max(140).optional(),
  offset: z.number().int().nonnegative().default(0),
}).strict();
const method = { type: "string", description: "Exact method returned by feishu_bot_search, e.g. docs.+create" };
const payload = { type: "object", additionalProperties: true };
const callProperties = { method, params: payload, data: payload, options: payload };
const tools = [
  { name: "feishu_bot_search", risk: "search", description: "搜索飞书办公能力。query 按主题或域分页查找，method 精确查看参数和所需工具。",
    properties: { query: { type: "string" }, offset: { type: "integer", minimum: 0 }, method } },
  { name: "feishu_bot_read", risk: "read", description: "以飞书机器人身份查询。按搜索结果传 params、data 或 options。" },
  { name: "feishu_bot_write", risk: "write", description: "以飞书机器人身份创建或更新文档、多维表格、记录、日程等。按搜索结果传参。" },
  { name: "feishu_bot_manage", risk: "high-risk-write", description: "飞书标注的高风险操作，如删除与转移。明确目标和影响后按宿主审批执行。" },
] as const;
type Tool = typeof tools[number];
type Connection = { id: string; signal: AbortSignal; binding?: string };
type Resolve = (user: number, appId: string) => Connection | undefined;
type BotCli = Awaited<ReturnType<typeof openBotCli>>;

function redacted(value: unknown) {
  const text = JSON.stringify(value, (key, val) =>
    /^(?:app_?secret|access_?token|tenant_access_token|refresh_?token|authorization|user_access_token|app_access_token)$/i.test(key)
      ? undefined : val);
  return JSON.parse(text) as unknown;
}

// Share the existing office write journal. An unconfirmed call survives a
// restart. A confirmed operation may be explicitly requested in a later turn.
// The same-turn duplicate vs genuinely-unknown distinction lives in the shared
// claim helper (write-claim.ts) used by both identities.
export function registerBotOffice(resolve: Resolve, open = openBotCli) {
  const sessions = new WeakMap<AbortSignal, Promise<BotCli>>();
  let closed = false;
  function active({ userId, threadId, channelAccess }: BuiltinScope) {
    if (closed || !channelAccess) return;
    const binding = liveBinding(userId, channelAccess.id);
    if (!binding || binding.channel !== "feishu" || binding.threadId !== threadId ||
        binding.audience !== channelAccess.audience) return;
    const connection = resolve(userId, binding.instanceId);
    if (!connection || connection.signal.aborted) return;
    return connection;
  }
  async function execute(tool: Tool, context: ToolInvocationContext) {
    function reply(body: Data, isError = false) {
      const payload = boundOfficeResult(redacted({ identity: "bot", ...body }));
      return toolResult(botId, tool.name, {
        content: [{ type: "text", text: JSON.stringify(payload) }], isError,
      });
    }
    function current() {
      const run = context.turnId && agentRunRepository.get(context.turnId);
      if (!run || run.status !== "running" || !run.runtimeInput?.durableCandidate ||
          run.userId !== context.userId || run.threadId !== context.threadId) return;
      return active({ userId: run.userId, threadId: run.threadId, channelAccess: run.runtimeInput.channelAccess });
    }
    const connection = current();
    if (!connection) return reply({ error: "revoked" }, true);
    const { id, signal: lifetime } = connection;
    const signal = AbortSignal.any([lifetime, context.signal]);
    function check() {
      const live = current();
      if (signal.aborted || live?.signal !== lifetime || live.id !== id) throw new FeishuOfficeError("cancelled");
    }
    let claim: OfficeWriteClaim | undefined;
    try {
      let session = sessions.get(lifetime);
      if (!session) {
        session = open(id, lifetime).catch(error => { sessions.delete(lifetime); throw error; });
        sessions.set(lifetime, session);
      }
      const cli = await session;
      check();
      if (tool.risk === "search") {
        const input = search.parse(context.args);
        if (!input.method) return reply(searchCatalog(cli.catalog, input.query ?? "", input.offset));
        const { flags: _flags, ...detail } = await cli.describe(input.method);
        check();
        return reply({ ...detail, tool: tools.find(t => t.risk === detail.risk)?.name });
      }
      const args = botCall.parse(context.args);
      const entry = await cli.describe(args.method);
      check();
      const command = buildBotCommand(entry, args, tool.risk);
      await cli.prepare();
      check();
      const writing = tool.risk !== "read";
      if (writing) {
        claim = claimOfficeWrite(["bot", id, context.threadId!, args], context.turnId!);
        if (claim.duplicate) {
          return reply({ error: "duplicate", alreadySubmitted: true,
            action: "本轮已成功执行过相同的写入，未重复提交。如需再次修改，请按新的明确指令操作。" }, true);
        }
        if (claim.already) throw new FeishuOfficeError("unknown");
      }
      const data = await cli.call(command, writing, signal);
      check();
      claim?.done(true);
      return reply({ method: args.method, data });
    } catch (error) {
      const failure = error instanceof FeishuOfficeError ? error : undefined;
      const code = failure?.code ?? (error instanceof z.ZodError ? "invalid" : "unavailable");
      if (claim) {
        if (["unknown", "cancelled", "unavailable"].includes(code)) {
          return reply({ error: "unknown", action: "写入结果未确认。只读核对目标，不要重复提交。" }, true);
        }
        claim.done(false);
      }
      const action = code === "denied" ? "请核对飞书应用权限和资源访问范围，不切换个人身份。"
        : code === "invalid" ? "参数不符合官方 schema/help：先用 feishu_bot_search 的 method 查看必填项与类型，再按 input 重试。"
        : undefined;
      return reply({ error: code, detail: failure?.detail, missingScopes: failure?.missingScopes,
        ...(action ? { action } : {}) }, true);
    }
  }
  const unregister = tools.map(spec => {
    const read = spec.risk === "search" || spec.risk === "read";
    const [tool] = normalizeDiscoveredTools(botId, [{
      name: spec.name, description: spec.description,
      inputSchema: { type: "object", additionalProperties: false,
        properties: "properties" in spec ? spec.properties : callProperties,
        required: spec.risk === "search" ? [] : ["method"] },
      annotations: { readOnlyHint: read, destructiveHint: spec.risk === "high-risk-write", idempotentHint: read, openWorldHint: true },
    }]);
    return registerBuiltinTool({
      // The fingerprint is derived from the current conversation's live bot
      // connection (instance + credential generation), never a global
      // revision: an unrelated bot's reconnect or revoke must not invalidate
      // this conversation's tools, while a real revoke/credential change does.
      binding: scope => {
        if (!scope) return undefined;
        const connection = active(scope);
        return connection ? (connection.binding ?? connection.id) : undefined;
      },
      visible: scope => !!active(scope),
      implementation: { definition: projectTool(source, tool, summary), execute: ctx => execute(spec, ctx) },
    });
  });
  return {
    close() { closed = true; for (const remove of unregister) remove(); },
  };
}
