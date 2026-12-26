import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { getSqlite } from "@/db";
import { agentRunRepository } from "@/db/repositories/agent-run.repository";
import { currentLocalChatSession } from "@/services/chujie-observation.service";
import { registerBuiltinTool, type BuiltinScope } from "@/mcp/builtin";
import { connectorSummary, normalizeDiscoveredTools, projectTool, toolResult } from "@/mcp/client";
import type { ToolInvocationContext } from "@/tools/core/definitions";
import { liveBinding } from "../pi-channel/bindings";
import { feishuBotSettings } from "../feishu/bots";
import { boundOfficeResult } from "./result-budget";
import { botCall, buildBotCommand, scopeAvailability, searchCatalog } from "./bot-catalog";
import { claimOfficeWrite, type OfficeWriteClaim } from "./write-claim";
import {
  FeishuOfficeError, OFFICE_SCOPES, isOfficeVerificationUrl, localOfficeCli, revokeOfficeProfile, startDeviceLogin,
  type Data, type FeishuDeviceLogin, type FeishuOfficeCli, type Principal, type Problem,
} from "./cli";
import {
  discover, matchWrite, officeId, officeMethod, operations, requestFor, resultFor,
  toolScopes, tools, officeLink, type Operation,
} from "./operations";

type GrantRow = {
  id: string; app_id: string; principal_hash: string; secret_hash: string; user: number;
  profile: string; desktop: number; created_at: number;
};
type Access = { cli: FeishuOfficeCli; who: Principal; allowed: Set<Operation>; controller: AbortController };
export type OfficeState = "disabled" | "ready" | "checking" | "missing" | "version" | "unauthorized" |
  "unconfigured" | "mismatch" | "denied" | "unavailable";
type ProblemView = { state: OfficeState; missingScopes?: string[] };
type LoginStatus = "pending" | "ready" | "denied" | "expired" | "failed" | "cancelled";
type LoginFlow = {
  flowId: string; id: string; user: number; profile: string; controller: AbortController;
  expiresAt: number; createdAt: number; state: LoginStatus; error?: string; promise: Promise<void>;
};

export type FeishuOffice = {
  enabled: boolean; state: OfficeState; desktop?: boolean; version?: string;
  tools: string[]; grantedScopes?: string[]; missingScopes?: string[];
  requestedScopes?: string[];
  actualScopes?: string[];
  operations?: FeishuOfficeOperation[];
};
export type FeishuOfficeOperation = { id: string; available: boolean; missingScopes: string[] };
export type FeishuOfficeLoginPoll = {
  status: "pending" | "ready" | "denied" | "expired" | "failed"; office?: FeishuOffice; error?: string;
};

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const source = { id: officeId, displayName: "飞书办公 Feishu Office" };
const WRITE_TOOLS = new Set<Operation>(["feishu_base_record_update", "feishu_doc_update"]);
const sql = () => getSqlite();

const ACTION: Record<string, string> = {
  invalid: "检查参数（field_id、条件或 revisionId）后重试；文档 revision 冲突请先重新读取文档。",
  conflict: "文档已被修改，revisionId 过期。请重新读取文档确认最新内容后再决定是否修改，不要自动重发。",
  revoked: "飞书办公授权已撤销、停用或对话身份不符。不要改用终端或其他身份。",
  unauthorized: "飞书用户授权已失效或应用凭证变更。请在「渠道」重新完成 OAuth 授权。",
  unconfigured: "飞书办公本地配置缺失。请在「渠道」重新连接或授权。",
  mismatch: "授权身份与当前绑定的机器人或授权人不一致，已停止该办公授权。请在桌面检查绑定。",
  denied: "未获得所需权限。检查开发者后台权限发布、云文档/多维表格协作者权限或 OAuth 授权范围。",
  missing: "未找到官方 @larksuite/cli 原生二进制，请在运行环境安装后重试。飞书消息收发不受影响。",
  version: "飞书官方 CLI 版本不支持（需 >=1.0.101 且 <2.0.0）。请升级 @larksuite/cli。",
  unknown: "写入结果不明，已尝试回查但无法确认。不要重发同一写入，请用只读工具核对或由用户确认。",
  unavailable: "暂时无法连接飞书服务或 CLI 不可用。只读请求可稍后重试，写入不要自动重发。",
  cancelled: "调用已取消。",
};

function actionFor(code: string) {
  return ACTION[code] ?? ACTION.unavailable!;
}

// Generic personal-office tools: the same search/read/write/manage shape as the
// bot identity, but running under this grant's own OAuth profile. The catalog
// comes from the installed CLI's official metadata (see cli.ts loadCatalog).
const CLI_SUMMARY = "用当前飞书个人 OAuth 身份按官方 CLI 目录发现并调用办公操作。先用 feishu_office_search 查找方法和参数；仅本人桌面与已核验本人私聊可用。";
const CLI_SEARCH = z.object({
  query: z.string().max(180).optional(), method: z.string().max(140).optional(),
  offset: z.number().int().nonnegative().default(0),
}).strict();
const CLI_METHOD = { type: "string", description: "Exact method returned by feishu_office_search, e.g. docs.+create" };
const CLI_PAYLOAD = { type: "object", additionalProperties: true };
const CLI_CALL_PROPERTIES = { method: CLI_METHOD, params: CLI_PAYLOAD, data: CLI_PAYLOAD, options: CLI_PAYLOAD };
const CLI_TOOLS = [
  { name: "feishu_office_search", risk: "search", description: "搜索当前飞书个人 OAuth 可用的办公能力。query 按主题或域分页查找；method 精确查看参数和所需工具。",
    properties: { query: { type: "string" }, offset: { type: "integer", minimum: 0 }, method: CLI_METHOD } },
  { name: "feishu_office_read", risk: "read", description: "以飞书个人 OAuth 身份查询。按搜索结果传 params、data 或 options。" },
  { name: "feishu_office_write", risk: "write", description: "以飞书个人 OAuth 身份创建或更新文档、表格、记录等。按搜索结果传参。" },
  { name: "feishu_office_manage", risk: "high-risk-write", description: "飞书标注的高风险操作。明确目标和影响后按宿主审批执行。" },
] as const;
type CliTool = typeof CLI_TOOLS[number];

function viewState(code: Problem | OfficeState): OfficeState {
  switch (code) {
    case "disabled": case "ready": case "checking": case "missing": case "version":
    case "unauthorized": case "unconfigured": case "mismatch": case "denied":
      return code;
    default: return "unavailable";
  }
}

function setting(id: string): GrantRow | undefined {
  return sql().prepare("SELECT * FROM feishu_office_bots WHERE id=?").get(id) as GrantRow | undefined;
}

function botCredentials(id: string) {
  try {
    const settings = feishuBotSettings(id);
    if (!settings.enabled || !settings.appId || !settings.appSecret) return undefined;
    return settings;
  } catch { return undefined; }
}

function liveGrant(g: GrantRow) {
  const settings = botCredentials(g.id);
  return !!settings && settings.appId === g.app_id && sha256(settings.appSecret) === g.secret_hash;
}

export function officeGrantMatches(user: number, bindingId: string) {
  const route = liveBinding(user, bindingId);
  if (route?.channel !== "feishu" || route.kind !== "direct" || route.audience !== "owner") return false;
  const row = sql().prepare("SELECT * FROM feishu_office_bots WHERE user=? AND app_id=?")
    .get(user, route.instanceId) as GrantRow | undefined;
  return !!row && liveGrant(row);
}

function resolveRobot({ userId, threadId, channelAccess }: BuiltinScope): GrantRow | undefined {
  let row: GrantRow | undefined;
  if (channelAccess) {
    if (channelAccess.audience !== "owner") return;
    const route = liveBinding(userId, channelAccess.id);
    if (route?.channel !== "feishu" || route.kind !== "direct" || route.audience !== "owner" || route.threadId !== threadId) return;
    row = sql().prepare("SELECT * FROM feishu_office_bots WHERE user=? AND app_id=?")
      .get(userId, route.instanceId) as GrantRow | undefined;
  } else {
    const local = currentLocalChatSession();
    if (!local || local.userId !== userId || local.threadId !== threadId) return;
    const bound = sql().prepare("SELECT channel, instance_id, kind, is_owner FROM pi_channel_bindings WHERE user_id=? AND thread_id=?")
      .get(userId, threadId) as { channel: string; instance_id: string; kind: string; is_owner: number } | undefined;
    if (bound && (bound.channel !== "feishu" || bound.kind !== "direct" || !bound.is_owner)) return;
    const query = "SELECT * FROM feishu_office_bots WHERE user=? AND profile=? AND ";
    row = (bound
      ? sql().prepare(query + "app_id=?").get(userId, local.profileId, bound.instance_id)
      : sql().prepare(query + "desktop=1").get(userId, local.profileId)) as GrantRow | undefined;
  }
  if (row && !liveGrant(row)) return undefined;
  return row;
}

// Binding fingerprint source: the grant this conversation would execute as.
// Unlike resolveRobot it does not depend on the local-chat AsyncLocalStorage
// session, because approval resolution happens in a different request. The
// visibility decision still uses resolveRobot (and its session check).
function bindingGrant(scope: BuiltinScope): GrantRow | undefined {
  let row: GrantRow | undefined;
  if (scope.channelAccess) {
    if (scope.channelAccess.audience !== "owner") return;
    const route = liveBinding(scope.userId, scope.channelAccess.id);
    if (route?.channel !== "feishu" || route.kind !== "direct" || route.audience !== "owner" || route.threadId !== scope.threadId) return;
    row = sql().prepare("SELECT * FROM feishu_office_bots WHERE user=? AND app_id=?")
      .get(scope.userId, route.instanceId) as GrantRow | undefined;
  } else {
    const bound = sql().prepare("SELECT channel, instance_id, kind, is_owner FROM pi_channel_bindings WHERE user_id=? AND thread_id=?")
      .get(scope.userId, scope.threadId) as { channel: string; instance_id: string; kind: string; is_owner: number } | undefined;
    if (bound) {
      if (bound.channel !== "feishu" || bound.kind !== "direct" || !bound.is_owner) return;
      row = sql().prepare("SELECT * FROM feishu_office_bots WHERE user=? AND app_id=?")
        .get(scope.userId, bound.instance_id) as GrantRow | undefined;
    } else {
      row = sql().prepare("SELECT * FROM feishu_office_bots WHERE user=? AND desktop=1 LIMIT 1")
        .get(scope.userId) as GrantRow | undefined;
    }
  }
  if (row && !liveGrant(row)) return undefined;
  return row;
}

export function createFeishuOffice(
  open: typeof localOfficeCli = localOfficeCli,
  deviceLogin: (grantId: string, signal: AbortSignal) => Promise<FeishuDeviceLogin> = startDeviceLogin,
  cleanup: (grantId: string) => Promise<void> = revokeOfficeProfile,
) {
  sql().exec(
    "CREATE TABLE IF NOT EXISTS feishu_office_bots (" +
      "id TEXT PRIMARY KEY, app_id TEXT UNIQUE NOT NULL, secret_hash TEXT NOT NULL, principal_hash TEXT NOT NULL, user INTEGER NOT NULL," +
      "profile TEXT NOT NULL REFERENCES browser_profile_identities(profile_id) ON DELETE CASCADE," +
      "desktop INTEGER NOT NULL, created_at INTEGER NOT NULL);" +
    "CREATE UNIQUE INDEX IF NOT EXISTS feishu_office_desktop ON feishu_office_bots(user,profile) WHERE desktop=1;" +
    "CREATE TABLE IF NOT EXISTS feishu_office_writes (" +
      "id TEXT PRIMARY KEY, status TEXT NOT NULL, created_at INTEGER NOT NULL);",
  );
  const accounts = new Map<string, Access>();
  const pending = new Map<string, AbortController>();
  const problems = new Map<string, ProblemView>();
  const flows = new Map<string, LoginFlow>();
  const registered = new Map<Operation, () => void>();
  // Per-grant activation epoch: rotates on re-login or after the account was
  // lost, not on an ordinary re-check. Part of the scope binding fingerprint so
  // revoking and re-authorizing cannot restore an old approval boundary.
  const epochs = new Map<string, string>();
  // A run keeps the OAuth grant it started with; rebinding mid-run revokes
  // instead of silently executing with another grant.
  const runGrants = new Map<string, string>();
  let closed = false;
  function bindingFor(scope: BuiltinScope): string | undefined {
    const g = bindingGrant(scope);
    if (!g) return undefined;
    return sha256(JSON.stringify([g.id, g.principal_hash, g.secret_hash, epochs.get(g.id) ?? ""]));
  }

  function stop(id: string, reason: Problem | OfficeState, missingScopes?: string[]) {
    pending.get(id)?.abort();
    pending.delete(id);
    const previous = accounts.get(id);
    accounts.delete(id);
    previous?.controller.abort();
    if (reason === "disabled") problems.delete(id);
    else problems.set(id, { state: viewState(reason), ...(missingScopes?.length ? { missingScopes } : {}) });
    publish();
  }

  function ready(g: GrantRow) {
    const active = accounts.get(g.id);
    if (active && (active.who.appId !== g.app_id || !liveGrant(g) || active.cli.current?.() === false)) {
      stop(g.id, "unauthorized");
      return;
    }
    return active;
  }

  function view(user: number, profile: string, id: string): FeishuOffice {
    const g = setting(id);
    if (!g) {
      const problem = problems.get(id);
      if (problem) {
        return {
          enabled: false, state: problem.state, tools: [],
          requestedScopes: [...OFFICE_SCOPES],
          ...(problem.missingScopes ? { missingScopes: problem.missingScopes } : {}),
        };
      }
      return { enabled: false, state: "disabled", tools: [], requestedScopes: [...OFFICE_SCOPES] };
    }
    if (g.user !== user || g.profile !== profile) {
      return { enabled: false, state: "disabled", tools: [], requestedScopes: [...OFFICE_SCOPES] };
    }
    const active = ready(g);
    if (active) {
      const scopes = active.who.scopes;
      const operations: FeishuOfficeOperation[] = (Object.keys(tools) as Operation[]).map(id => ({
        id, available: active.allowed.has(id), missingScopes: toolScopes[id].filter(scope => !scopes.has(scope)),
      }));
      return {
        enabled: true, state: "ready", desktop: !!g.desktop, version: active.cli.version,
        tools: [...active.allowed],
        requestedScopes: [...OFFICE_SCOPES],
        grantedScopes: OFFICE_SCOPES.filter(s => scopes.has(s)),
        missingScopes: OFFICE_SCOPES.filter(s => !scopes.has(s)),
        actualScopes: [...scopes].sort((a, b) => a.localeCompare(b)),
        operations,
      };
    }
    const problem = problems.get(id);
    return {
      enabled: true, state: problem?.state ?? "unavailable", desktop: !!g.desktop, tools: [],
      requestedScopes: [...OFFICE_SCOPES],
      grantedScopes: [], missingScopes: problem?.missingScopes ?? [],
    };
  }

  // Official scope feedback must be reflected in what Mira reports, for both the
  // seven fixed tools and the dynamically discovered ones; otherwise a granted
  // scope keeps looking available after the platform rejected it.
  function pruneScopes(g: GrantRow, active: Access, missing: Iterable<string>) {
    if (accounts.get(g.id) !== active) return;
    let changed = false;
    for (const scope of missing) {
      if (!active.who.scopes.delete(scope)) continue;
      changed = true;
    }
    if (!changed) return;
    active.allowed = discover(active.who.scopes);
    publish();
  }

  function handleRuntimeError(error: unknown, g: GrantRow, active: Access, tool: Operation, fallback: Problem) {
    const err = error instanceof FeishuOfficeError ? error : undefined;
    const code: Problem = err ? err.code : fallback;
    if (accounts.get(g.id) === active) {
      if (code === "denied" && err?.detail === "scope") {
        const reported = (err.missingScopes ?? []).filter(s => (OFFICE_SCOPES as readonly string[]).includes(s));
        pruneScopes(g, active, reported.length ? reported : toolScopes[tool]);
      } else if (code === "denied" && err?.detail === "app") {
        stop(g.id, "denied");
      } else if (["mismatch", "unauthorized", "unconfigured", "missing", "version"].includes(code)) {
        stop(g.id, code);
      }
    }
    return code;
  }

  function readBack(tool: Operation, cli: FeishuOfficeCli, body: Data, signal: AbortSignal) {
    if (tool === "feishu_base_record_update") {
      return cli.call("base.record-get", {
        baseToken: body.baseToken, tableId: body.tableId, recordId: body.recordId,
        fieldIds: Object.keys((body.fields ?? {}) as Data),
      }, signal);
    }
    return cli.call("docs.fetch", { docToken: body.docToken, detail: "simple" }, signal);
  }

  function writePayload(tool: Operation, body: Data, who: Principal, extra: Data, readRaw?: Data) {
    if (tool === "feishu_base_record_update") {
      return { ...extra, tableId: body.tableId, recordId: body.recordId,
        link: officeLink(who, "base", String(body.baseToken), String(body.tableId)) };
    }
    const doc = readRaw?.document && typeof readRaw.document === "object"
      ? readRaw.document as Record<string, unknown> : undefined;
    const docKind = body.docKind === "wiki" ? "wiki" : "docx";
    const linkToken = docKind === "wiki" ? String(body.docToken)
      : (typeof doc?.document_id === "string" && doc.document_id ? doc.document_id : String(body.docToken));
    return {
      ...extra,
      documentId: typeof doc?.document_id === "string" ? doc.document_id : String(body.docToken),
      ...(typeof doc?.revision_id === "number" ? { revisionId: doc.revision_id } : {}),
      link: officeLink(who, docKind, linkToken),
    };
  }

  async function verifyAndRefresh(g: GrantRow, active: Access, signal: AbortSignal) {
    const principal = await active.cli.verify(signal);
    if (principal.appId !== active.who.appId || principal.openId !== active.who.openId ||
        principal.domain !== active.who.domain) throw new FeishuOfficeError("mismatch");
    const before = active.allowed.size;
    active.who.scopes = new Set(principal.scopes);
    const allowedNow = discover(active.who.scopes);
    for (const op of [...active.allowed]) if (!allowedNow.has(op)) active.allowed.delete(op);
    if (active.allowed.size !== before) publish();
  }

  async function invoke(tool: Operation, context: ToolInvocationContext) {
    const reply = (value: unknown, isError = false) => toolResult(officeId, tool, {
      content: [{ type: "text", text: JSON.stringify(boundOfficeResult(value)) }], isError,
    });
    function resolve() {
      const run = context.turnId && agentRunRepository.get(context.turnId);
      if (!run || !run.runtimeInput?.durableCandidate || run.status !== "running" ||
          run.userId !== context.userId || run.threadId !== context.threadId) return;
      return resolveRobot({ userId: run.userId, threadId: run.threadId, channelAccess: run.runtimeInput.channelAccess });
    }
    const g = resolve();
    if (context.turnId && g) {
      const anchored = runGrants.get(context.turnId);
      if (anchored && anchored !== g.id) return reply({ error: "revoked", action: actionFor("revoked") }, true);
      if (!anchored) {
        if (runGrants.size > 1000) runGrants.delete(runGrants.keys().next().value!);
        runGrants.set(context.turnId, g.id);
      }
    }
    const active = g && ready(g);
    if (!g || !active || !active.allowed.has(tool)) return reply({ error: "revoked", action: actionFor("revoked") }, true);
    const signal = AbortSignal.any([active.controller.signal, context.signal]);
    const current = () => !signal.aborted && accounts.get(g.id) === active && active.allowed.has(tool) &&
      resolve()?.id === g.id && ready(g) === active;
    if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);

    let body: Data;
    try { body = requestFor(tool, context.args); }
    catch { return reply({ error: "invalid", action: actionFor("invalid") }, true); }

    try {
      await verifyAndRefresh(g, active, signal);
      if (signal.aborted) return reply({ error: "cancelled", action: actionFor("cancelled") }, true);
      if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
      if (!active.allowed.has(tool)) return reply({ error: "denied", action: actionFor("denied") }, true);
    } catch (error) {
      const code = handleRuntimeError(error, g, active, tool, "unavailable");
      return reply({ error: code, action: actionFor(code) }, true);
    }

    const writing = WRITE_TOOLS.has(tool);
    if (!writing) {
      try {
        const raw = await active.cli.call(officeMethod[tool], body, signal);
        if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
        return reply(resultFor(tool, raw, body, active.who));
      } catch (error) {
        const code = handleRuntimeError(error, g, active, tool, "unavailable");
        return reply({ error: code, action: actionFor(code) }, true);
      }
    }

    // External writes are claimed before handoff. An unknown outcome within
    // the window can only read back, never write a second time; a write that
    // was already confirmed (this turn or an earlier turn) can be requested
    // again explicitly. `status` stores the confirming turn id, or 'unknown'.
    const turn = context.turnId ?? "applied";
    const claim = claimOfficeWrite([g.user, active.who.appId, active.who.openId, tool, body], turn);
    const already = claim.already;
    if (claim.duplicate) {
      return reply({ error: "duplicate", alreadySubmitted: true,
        action: "本轮已成功执行过相同的写入，未重复提交。如需再次修改，请按新的明确指令操作。" }, true);
    }
    let receipt: Data | undefined;
    let beforeRaw: Data | undefined;
    if (!already) {
      // The pre-write document content is the baseline for read-back
      // verification; without it the write result stays "unknown".
      if (tool === "feishu_doc_update") {
        try { beforeRaw = await readBack(tool, active.cli, body, signal); } catch { beforeRaw = undefined; }
        if (!current()) return reply({ status: "unknown", error: "revoked", action: actionFor("revoked") }, true);
      }
      try {
        receipt = await active.cli.call(officeMethod[tool], body, signal);
      } catch (error) {
        const code = error instanceof FeishuOfficeError ? error.code : "unknown";
        // Cancellation, timeout and transport failures can happen after handoff.
        // Only a definitive rejection can release this claim.
        if (!signal.aborted && !["unknown", "cancelled", "unavailable"].includes(code)) {
          claim.done(false);
          handleRuntimeError(error, g, active, tool, "unknown");
          return reply({ error: code, action: actionFor(code) }, true);
        }
      }
    }
    const ignored = Array.isArray(receipt?.ignored_fields)
      ? receipt.ignored_fields.filter((f): f is string => typeof f === "string").slice(0, 30) : [];
    const uncertain = {
      status: "unknown", verified: false, alreadySubmitted: already,
      ...(ignored.length ? { ignoredFields: ignored } : {}), note: actionFor("unknown"),
    };
    const revoked = () => reply({ status: "unknown", error: "revoked", action: actionFor("revoked") }, true);
    if (!current()) return revoked();
    try {
      const raw = await readBack(tool, active.cli, body, signal);
      if (!current()) return revoked();
      const match = matchWrite(tool, body, raw, beforeRaw, receipt);
      if (!match.verified || ignored.length) {
        return reply(writePayload(tool, body, active.who, {
          ...uncertain, ...(match.mismatchedFields ? { mismatchedFields: match.mismatchedFields } : {}),
        }, raw), true);
      }
      claim.done(true);
      return reply(writePayload(tool, body, active.who, {
        status: receipt ? "verified" : "reconciled_applied", applied: true, verified: true,
        reconciled: !receipt, alreadySubmitted: already,
      }, raw));
    } catch (error) {
      if (!current()) return revoked();
      const code = handleRuntimeError(error, g, active, tool, "unavailable");
      return reply(writePayload(tool, body, active.who, { ...uncertain, error: code }), true);
    }
  }

  // Shared generic execution for the personal identity: official catalog entry
  // -> describe (on demand) -> structured command -> host approval/write claim.
  async function invokeCli(spec: CliTool, context: ToolInvocationContext) {
    const reply = (value: unknown, isError = false) => toolResult(officeId, spec.name, {
      content: [{ type: "text", text: JSON.stringify(boundOfficeResult(value)) }], isError,
    });
    function resolveRun() {
      const run = context.turnId && agentRunRepository.get(context.turnId);
      if (!run || !run.runtimeInput?.durableCandidate || run.status !== "running" ||
          run.userId !== context.userId || run.threadId !== context.threadId) return;
      return resolveRobot({ userId: run.userId, threadId: run.threadId, channelAccess: run.runtimeInput.channelAccess });
    }
    const g = resolveRun();
    if (context.turnId && g) {
      const anchored = runGrants.get(context.turnId);
      if (anchored && anchored !== g.id) return reply({ error: "revoked", action: actionFor("revoked") }, true);
      if (!anchored) {
        if (runGrants.size > 1000) runGrants.delete(runGrants.keys().next().value!);
        runGrants.set(context.turnId, g.id);
      }
    }
    const active = g && ready(g);
    if (!g || !active) return reply({ error: "revoked", action: actionFor("revoked") }, true);
    const signal = AbortSignal.any([active.controller.signal, context.signal]);
    const current = () => !signal.aborted && accounts.get(g.id) === active &&
      resolveRun()?.id === g.id && ready(g) === active;
    if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
    const cli = active.cli;
    if (!cli.catalog || !cli.describe || !cli.callCommand)
      return reply({ error: "unavailable", action: actionFor("unavailable") }, true);
    let claim: OfficeWriteClaim | undefined;
    try {
      if (spec.risk === "search") {
        const input = CLI_SEARCH.parse(context.args);
        if (!input.method) {
          const catalog = await cli.catalog();
          const result = searchCatalog(catalog, input.query ?? "", input.offset);
          if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
          return reply({ ...result, methods: result.methods.map(m => ({ ...m,
            availability: scopeAvailability(catalog.get(m.method), active.who.scopes) })) });
        }
        const { flags: _flags, ...detail } = await cli.describe(input.method);
        if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
        return reply({ ...detail, tool: CLI_TOOLS.find(t => t.risk === detail.risk)?.name,
          availability: scopeAvailability(detail, active.who.scopes) });
      }
      const args = botCall.parse(context.args);
      const entry = await cli.describe(args.method);
      if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
      const command = buildBotCommand(entry, args, spec.risk, "user");
      try {
        await verifyAndRefresh(g, active, signal);
      } catch (error) {
        const code = error instanceof FeishuOfficeError ? error.code : "unavailable";
        if (["mismatch", "unauthorized", "unconfigured", "missing", "version"].includes(code)) stop(g.id, code);
        return reply({ error: code, action: actionFor(code) }, true);
      }
      if (signal.aborted) return reply({ error: "cancelled", action: actionFor("cancelled") }, true);
      if (!current()) return reply({ error: "revoked", action: actionFor("revoked") }, true);
      const writing = spec.risk !== "read";
      if (writing) {
        const turn = context.turnId ?? "applied";
        claim = claimOfficeWrite(["user-cli", g.user, active.who.appId, active.who.openId, args], turn);
        if (claim.duplicate) return reply({ error: "duplicate", alreadySubmitted: true,
          action: "本轮已成功执行过相同的写入，未重复提交。如需再次修改，请按新的明确指令操作。" }, true);
        if (claim.already) return reply({ error: "unknown", action: actionFor("unknown") }, true);
      }
      const data = await cli.callCommand(command, writing, signal);
      if (!current()) return reply(writing
        ? { error: "unknown", action: actionFor("unknown") }
        : { error: "revoked", action: actionFor("revoked") }, true);
      claim?.done(true);
      return reply({ identity: "user", method: args.method, data });
    } catch (error) {
      const failure = error instanceof FeishuOfficeError ? error : undefined;
      const code = failure?.code ?? (error instanceof z.ZodError ? "invalid" : "unavailable");
      if (claim) {
        if (["unknown", "cancelled", "unavailable"].includes(code))
          return reply({ error: "unknown", action: "写入结果未确认。只读核对目标，不要重复提交。" }, true);
        claim.done(false);
      }
      // A dynamic method has no fixed Operation, so trust exactly the scopes the
      // official CLI reported (never invent one) and reflect them in availability.
      if (code === "denied" && failure?.detail === "scope" && failure.missingScopes?.length) {
        pruneScopes(g, active, failure.missingScopes);
      }
      return reply({ identity: "user", error: code, detail: failure?.detail, missingScopes: failure?.missingScopes,
        action: actionFor(code) }, true);
    }
  }

  // The dynamic personal tools share the same builtin-tool path, scope-derived
  // binding and visibility as the seven fixed tools. They exist only while a
  // personal grant is active, so a second office instance never collides.
  let cliUnregister: Array<() => void> | undefined;
  function syncCliTools() {
    if (accounts.size && !cliUnregister) {
      cliUnregister = CLI_TOOLS.map(spec => {
        const read = spec.risk === "search" || spec.risk === "read";
        const [tool] = normalizeDiscoveredTools(officeId, [{
          name: spec.name, description: spec.description,
          inputSchema: { type: "object", additionalProperties: false,
            properties: "properties" in spec ? spec.properties : CLI_CALL_PROPERTIES,
            required: spec.risk === "search" ? [] : ["method"] },
          annotations: { readOnlyHint: read, destructiveHint: spec.risk === "high-risk-write", idempotentHint: read, openWorldHint: true },
        }]);
        return registerBuiltinTool({
          binding: scope => (scope ? bindingFor(scope) : undefined),
          visible: scope => { const g = resolveRobot(scope); return !!g && !!ready(g); },
          implementation: { definition: projectTool(source, tool, CLI_SUMMARY), execute: context => invokeCli(spec, context) },
        });
      });
    } else if (!accounts.size && cliUnregister) {
      for (const remove of cliUnregister) remove();
      cliUnregister = undefined;
    }
  }

  function publish() {
    const summary = connectorSummary(
      "飞书办公。仅本人桌面与绑定的本人私聊可用；只读字段/记录与文档，按明确指令在宿主审批后更新。写入不明先回查不重试，群聊与访客不可用。");
    for (const name of operations) {
      if (![...accounts.values()].some(a => a.allowed.has(name))) {
        if (registered.has(name)) {
          registered.get(name)?.();
          registered.delete(name);
        }
        continue;
      }
      if (registered.has(name)) continue;
      const read = !WRITE_TOOLS.has(name);
      const [tool] = normalizeDiscoveredTools(officeId, [{ name, ...tools[name],
        annotations: { readOnlyHint: read, destructiveHint: false, idempotentHint: read, openWorldHint: true } }]);
      const definition = projectTool(source, tool, summary);
      registered.set(name, registerBuiltinTool({
        // Scope-derived fingerprint: only this conversation's grant identity
        // (plus its activation epoch) decides the binding. An unrelated grant
        // change or re-check does not invalidate this run.
        binding: scope => (scope ? bindingFor(scope) : undefined),
        visible: scope => {
          const g = resolveRobot(scope);
          if (!g) return false;
          return !!ready(g)?.allowed.has(name);
        },
        implementation: { definition, execute: context => invoke(name, context) },
      }));
    }
    syncCliTools();
  }

  function clearDesktop(user: number, profile: string) {
    sql().prepare("UPDATE feishu_office_bots SET desktop=0 WHERE user=? AND profile=?").run(user, profile);
  }

  async function connect(user: number, profile: string, id: string, desktop?: boolean, login?: AbortSignal) {
    if (closed) return view(user, profile, id);
    const existing = setting(id);
    if (existing && (existing.user !== user || existing.profile !== profile)) throw new FeishuOfficeError("denied");
    if (login?.aborted) throw new FeishuOfficeError("cancelled");
    const wasActive = accounts.has(id);
    stop(id, "checking");
    const controller = new AbortController();
    const signal = login ? AbortSignal.any([login, controller.signal]) : controller.signal;
    pending.set(id, controller);
    try {
      const original = botCredentials(id);
      if (!original) throw new FeishuOfficeError("unauthorized");
      const cli = await open(id, signal);
      const who = await cli.verify(signal);
      signal.throwIfAborted();
      const principalHash = sha256(JSON.stringify([who.domain, who.appId, who.openId]));
      // Only the initiating desktop OAuth flow may establish or switch a grant.
      if (!login && !existing) throw new FeishuOfficeError("unauthorized");
      if (!login && existing && (existing.principal_hash !== principalHash || !liveGrant(existing)))
        throw new FeishuOfficeError("mismatch");
      // The seven fixed tools keep their scope gate, but an empty set must not
      // fail the whole grant: the dynamic catalog is bounded by the official
      // metadata and the actual OAuth scopes, not by these six.
      const allowed = discover(who.scopes);
      const previous = setting(id);
      if (previous && (previous.user !== user || previous.profile !== profile)) throw new FeishuOfficeError("denied");
      if (sql().prepare("SELECT 1 FROM feishu_office_bots WHERE app_id=? AND id<>?").get(who.appId, id))
        throw new FeishuOfficeError("mismatch");
      const fresh = botCredentials(id);
      if (!fresh || fresh.appId !== who.appId || fresh.appId !== original.appId || fresh.appSecret !== original.appSecret) throw new FeishuOfficeError("unauthorized");
      const first = !sql().prepare("SELECT 1 FROM feishu_office_bots WHERE user=? AND profile=?").get(user, profile);
      const useDesktop = desktop ?? (previous ? !!previous.desktop : first);
      sql().transaction(() => {
        if (useDesktop) clearDesktop(user, profile);
        sql().prepare(
          "INSERT INTO feishu_office_bots(id,app_id,secret_hash,principal_hash,user,profile,desktop,created_at) VALUES(?,?,?,?,?,?,?,?) " +
          "ON CONFLICT(id) DO UPDATE SET principal_hash=excluded.principal_hash, app_id=excluded.app_id, secret_hash=excluded.secret_hash, desktop=excluded.desktop",
        ).run(id, who.appId, sha256(fresh.appSecret), principalHash, user, profile, Number(useDesktop), Date.now());
      })();
      accounts.set(id, { cli, who, allowed, controller });
      if (login || !wasActive || !epochs.has(id)) epochs.set(id, randomUUID());
      problems.delete(id);
      publish();
    } catch (error) {
      if (!signal.aborted) {
        const rawCode = error instanceof FeishuOfficeError ? error.code : "unavailable";
        const state = viewState(rawCode);
        const missing = error instanceof FeishuOfficeError && error.code === "denied" && error.detail === "scope"
          ? (error.missingScopes?.length ? error.missingScopes : [...OFFICE_SCOPES]) : undefined;
        stop(id, state, missing);
      }
    } finally {
      if (pending.get(id) === controller) {
        pending.delete(id);
        if (signal.aborted) stop(id, existing ? "unauthorized" : "disabled");
      }
    }
    return view(user, profile, id);
  }

  async function update(user: number, profile: string, id: string, enabled: boolean, desktop?: boolean) {
    const current = setting(id);
    if (current && (current.user !== user || current.profile !== profile)) throw new FeishuOfficeError("denied");
    if (!enabled) {
      await invalidate(id);
    } else if (current && desktop !== undefined && ready(current)) {
      sql().transaction(() => {
        if (desktop) clearDesktop(user, profile);
        sql().prepare("UPDATE feishu_office_bots SET desktop=? WHERE id=?").run(Number(desktop), id);
      })();
      publish();
    } else {
      return connect(user, profile, id, desktop);
    }
    return view(user, profile, id);
  }

  // Synchronous revoke of capability and DB row happens before the first await,
  // so callers immediately see tools unregistered and zero office execution.
  // OAuth token/keychain cleanup and directory removal run on fresh timeouts.
  async function invalidate(id: string) {
    for (const flow of flows.values()) {
      if (flow.id === id && flow.state === "pending") {
        flow.state = "cancelled";
        flow.controller.abort();
      }
    }
    stop(id, "disabled");
    epochs.delete(id);
    sql().prepare("DELETE FROM feishu_office_bots WHERE id=?").run(id);
    try { await cleanup(id); } catch { /* best-effort local & keychain cleanup */ }
  }

  async function start() {
    const enabled = sql().prepare("SELECT * FROM feishu_office_bots").all() as GrantRow[];
    await Promise.all(enabled.map(g => connect(g.user, g.profile, g.id)));
  }

  // App shutdown: abort running processes and unregister tools without deleting
  // persisted grant rows or OAuth directories, so login survives restart.
  function close() {
    closed = true;
    for (const flow of flows.values()) {
      if (flow.state === "pending") { flow.state = "cancelled"; flow.controller.abort(); }
    }
    flows.clear();
    for (const controller of pending.values()) controller.abort();
    pending.clear();
    for (const active of accounts.values()) active.controller.abort();
    accounts.clear();
    problems.clear();
    for (const remove of registered.values()) remove();
    registered.clear();
    if (cliUnregister) { for (const remove of cliUnregister) remove(); cliUnregister = undefined; }
  }

  function pruneFlows() {
    const cutoff = Date.now() - 20 * 60_000;
    for (const [flowId, flow] of flows) {
      if (flow.createdAt < cutoff || (flow.expiresAt < Date.now() && flow.state !== "pending")) {
        if (flow.state === "pending") { flow.state = "expired"; flow.controller.abort(); }
        flows.delete(flowId);
      }
    }
  }

  async function startLogin(user: number, profile: string, id: string) {
    if (closed) throw new FeishuOfficeError("unavailable");
    const current = setting(id);
    if (current && (current.user !== user || current.profile !== profile)) throw new FeishuOfficeError("denied");
    if (!botCredentials(id)) throw new FeishuOfficeError("unauthorized");
    pruneFlows();
    for (const flow of flows.values()) {
      if (flow.id === id && flow.state === "pending") { flow.state = "cancelled"; flow.controller.abort(); }
    }
    // Keep the existing ready grant usable while the new login is pending.
    // A cancelled/failed re-login must leave the previous authorization intact;
    // connect() swaps the identity only after the new login succeeds.
    const controller = new AbortController();
    const flowId = randomUUID();
    const flow: LoginFlow = {
      flowId, id, user, profile, controller, expiresAt: Date.now() + 120_000,
      createdAt: Date.now(), state: "pending", promise: Promise.resolve(),
    };
    // A revoke or shutdown must also cancel the initial device-code request.
    flows.set(flowId, flow);
    let handle: FeishuDeviceLogin;
    try {
      handle = await deviceLogin(id, controller.signal);
      if (controller.signal.aborted) throw new FeishuOfficeError("cancelled");
    } catch (error) {
      flows.delete(flowId);
      throw error;
    }
    if (!isOfficeVerificationUrl(handle.verificationUrl) || !(handle.expiresIn > 0)) {
      controller.abort();
      flows.delete(flowId);
      throw new FeishuOfficeError("unavailable");
    }
    flow.expiresAt = Date.now() + handle.expiresIn * 1000;
    flow.promise = (async () => {
      try {
        await handle.complete(controller.signal);
        if (controller.signal.aborted || flow.state !== "pending") { if (flow.state === "pending") flow.state = "cancelled"; return; }
        if (Date.now() >= flow.expiresAt) { flow.state = "expired"; return; }
        const result = await connect(user, profile, id, undefined, controller.signal);
        if (flow.state !== "pending") return;
        if (result.state === "ready") flow.state = "ready";
        else {
          flow.state = result.state === "denied" ? "denied" : "failed";
          flow.error = result.state;
        }
      } catch (error) {
        if (flow.state !== "pending") return;
        if (controller.signal.aborted) { flow.state = "cancelled"; return; }
        const code: Problem = error instanceof FeishuOfficeError ? error.code : "unavailable";
        if (Date.now() >= flow.expiresAt || (code === "unavailable" && error instanceof FeishuOfficeError && error.detail === "timeout")) {
          flow.state = "expired";
          return;
        }
        flow.state = code === "denied" ? "denied" : "failed";
        flow.error = code;
      }
    })();
    void flow.promise.catch(() => undefined);
    return { flowId, verificationUrl: handle.verificationUrl, expiresAt: flow.expiresAt };
  }

  function pollLogin(user: number, id: string, flowId: string, profile: string): FeishuOfficeLoginPoll {
    const flow = flows.get(flowId);
    if (!flow || flow.user !== user || flow.profile !== profile || flow.id !== id) {
      return { status: "failed", error: "unavailable", office: view(user, profile, id) };
    }
    if (flow.state === "pending" && Date.now() >= flow.expiresAt) {
      flow.state = "expired";
      flow.controller.abort();
    }
    const status = flow.state === "cancelled" ? "failed" : flow.state;
    return { status, office: view(user, profile, id), ...(flow.error ? { error: flow.error } : {}) };
  }

  function cancelLogin(user: number, id: string, flowId?: string, profile?: string) {
    for (const [key, flow] of flows) {
      if (flow.user === user && (!profile || flow.profile === profile) && flow.id === id && (!flowId || flow.flowId === flowId)) {
        if (flow.state === "pending") { flow.state = "cancelled"; flow.controller.abort(); }
        flows.delete(key);
      }
    }
    return { cancelled: true };
  }

  return {
    start, view, update, invalidate, close,
    startLogin, pollLogin, cancelLogin,
  };
}
