import { addShortcuts, parseBotCatalog, parseDomainNames, shortcutSpec, type BotCatalog, type BotCommand, type CatalogIdentity, type Entry } from "./bot-catalog";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { resolveAppDataStorageRoot } from "@/utils/app-data-storage-root";
import { feishuBotSettings } from "../feishu/bots";

export type Problem = "missing" | "version" | "unauthorized" | "unconfigured" | "mismatch" | "denied" |
  "invalid" | "conflict" | "unknown" | "unavailable" | "cancelled";
export type ErrorDetail = "scope" | "resource" | "policy" | "partial" | "timeout" | "app";

// Error messages never carry CLI stderr, hints, URLs, tokens or argv. Only the
// fixed Problem code and scoped metadata cross the host boundary.
export class FeishuOfficeError extends Error {
  constructor(readonly code: Problem, readonly detail?: ErrorDetail, readonly missingScopes?: string[]) {
    super(code);
    this.name = "FeishuOfficeError";
  }
}

export type Data = Record<string, unknown>;
export type Method = "base.table-list" | "base.field-list" | "base.record-list" | "base.record-get" |
  "base.record-update" | "docs.fetch" | "docs.update";

export const OFFICE_SCOPES = [
  "base:table:read",
  "base:field:read",
  "base:record:read",
  "base:record:update",
  "docx:document:readonly",
  "docx:document:write_only",
] as const;

export type Principal = { appId: string; openId: string; domain: "feishu" | "lark"; scopes: Set<string> };
export interface FeishuOfficeCli {
  version: string;
  current?(): boolean;
  verify(signal: AbortSignal): Promise<Principal>;
  call(method: Method, data: Data, signal: AbortSignal): Promise<Data>;
  // Dynamic catalog for the generic personal tools (optional for test doubles
  // that only exercise the seven fixed tools).
  catalog?(): Promise<BotCatalog>;
  describe?(method: string): Promise<Entry>;
  callCommand?(command: BotCommand, writing: boolean, signal: AbortSignal): Promise<Data>;
}

export type OfficeDirs = { root: string; config: string; data: string; home: string; cwd: string };
const PROFILE = "mira-office";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

// Each grant has an isolated config, keychain-data and HOME directory so we
// never read, rebind or overwrite a developer's system lark-cli profile.
export function officeDirs(grantId: string): OfficeDirs {
  const root = path.join(resolveAppDataStorageRoot(), "feishu-office", sha256(grantId).slice(0, 32));
  const dirs: OfficeDirs = {
    root,
    config: path.join(root, "config"),
    data: path.join(root, "data"),
    home: path.join(root, "home"),
    cwd: root,
  };
  for (const dir of [dirs.root, dirs.config, dirs.data, dirs.home]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") {
      try { chmodSync(dir, 0o700); } catch { /* filesystems without POSIX modes */ }
    }
  }
  return dirs;
}

function assertOfficeRoot(root: string) {
  const base = path.resolve(resolveAppDataStorageRoot());
  const resolved = path.resolve(root);
  if (!/^[a-f0-9]{32}$/.test(path.basename(resolved)) ||
      path.basename(path.dirname(resolved)) !== "feishu-office" ||
      path.resolve(path.dirname(path.dirname(resolved))) !== base) {
    throw new Error("Refusing to clean unexpected Feishu Office directory");
  }
  return resolved;
}

const ENV_ALLOWLIST = [
  "PATH", "Path", "SystemRoot", "windir", "APPDATA", "LOCALAPPDATA", "ProgramData",
  "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR",
];

export function cleanOfficeEnv(dirs: OfficeDirs, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_ALLOWLIST) {
    if (typeof base[key] === "string" && base[key]!.length > 0) env[key] = base[key];
  }
  if (!env.PATH && env.Path) env.PATH = env.Path;
  delete env.Path;
  env.HOME = dirs.home;
  env.USERPROFILE = dirs.home;
  env.LARKSUITE_CLI_CONFIG_DIR = dirs.config;
  env.LARKSUITE_CLI_DATA_DIR = dirs.data;
  env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER = "1";
  env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER = "1";
  return env;
}

export function buildOfficeArgv(method: Method, data: Data): { args: string[]; stdin?: string } {
  const str = (v: unknown) => String(v);
  const profile = [`--profile=${PROFILE}`, "--as=user"];
  const fieldFlags = Array.isArray(data.fieldIds) ? data.fieldIds.map(f => `--field-id=${str(f)}`) : [];
  switch (method) {
    case "base.table-list":
      return { args: ["base", "+table-list", `--base-token=${str(data.baseToken)}`,
        `--offset=${str(data.offset)}`, `--limit=${str(data.limit)}`, "--format=json", ...profile] };
    case "base.field-list":
      return { args: ["base", "+field-list", `--base-token=${str(data.baseToken)}`, `--table-id=${str(data.tableId)}`,
        `--offset=${str(data.offset)}`, `--limit=${str(data.limit)}`, "--format=json", ...profile] };
    case "base.record-list":
      return { args: ["base", "+record-list", `--base-token=${str(data.baseToken)}`, `--table-id=${str(data.tableId)}`,
        ...fieldFlags,
        ...(typeof data.filterJson === "string" && data.filterJson ? [`--filter-json=${data.filterJson}`] : []),
        ...(typeof data.sortJson === "string" && data.sortJson ? [`--sort-json=${data.sortJson}`] : []),
        `--offset=${str(data.offset)}`, `--limit=${str(data.limit)}`, "--format=json", ...profile] };
    case "base.record-get":
      return { args: ["base", "+record-get", `--base-token=${str(data.baseToken)}`, `--table-id=${str(data.tableId)}`,
        `--record-id=${str(data.recordId)}`, ...fieldFlags, "--format=json", ...profile] };
    case "base.record-update":
      return { args: ["base", "+record-batch-update", `--base-token=${str(data.baseToken)}`,
        `--table-id=${str(data.tableId)}`,
        `--json=${JSON.stringify({ update_records: { [str(data.recordId)]: data.fields } })}`,
        "--format=json", ...profile] };
    case "docs.fetch":
      // Official CLI only exports block IDs in xml mode; markdown downgrades with-ids to simple.
      return { args: ["docs", "+fetch", `--doc=${str(data.docToken)}`,
        `--doc-format=${data.detail === "with-ids" ? "xml" : "markdown"}`,
        `--detail=${str(data.detail ?? "simple")}`, "--format=json", ...profile] };
    case "docs.update":
      return { args: ["docs", "+update", `--doc=${str(data.docToken)}`, `--command=${str(data.command)}`,
        "--doc-format=markdown", `--revision-id=${str(data.revisionId)}`, "--content=-",
        ...(data.command === "str_replace" ? [`--pattern=${str(data.pattern ?? "")}`] : []),
        ...(data.command === "block_insert_after" || data.command === "block_replace"
          ? (typeof data.blockId === "string" && data.blockId ? [`--block-id=${data.blockId}`] : []) : []),
        "--format=json", ...profile],
        stdin: typeof data.content === "string" ? data.content : "" };
  }
}

type RunInfo = { code?: number | null; signal?: string | null; killed?: boolean; timedOut?: boolean };
const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
  if (!raw || raw.length > 32 * 1024 * 1024) return;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return; }
};

// Shortcut help does not mark required flags. The CLI's own --dry-run
// validation reports the missing required flag names; use only that official
// message and never guess a field.
export function requiredShortcutFlags(stdout: string, stderr: string): string[] {
  const envelope = parseJsonObject(stderr) ?? parseJsonObject(stdout);
  const error = envelope?.error && typeof envelope.error === "object" && !Array.isArray(envelope.error)
    ? envelope.error as Record<string, unknown> : undefined;
  const message = typeof error?.message === "string" ? error.message : "";
  const match = /required flag\(s\) (.+) not set/.exec(message);
  return match ? [...match[1]!.matchAll(/"([a-z0-9-]+)"/g)].map(m => m[1]!) : [];
}

export function mapOfficeError(stderr: string, stdout: string, info: RunInfo,
  opts: { writing: boolean; aborted: boolean }): FeishuOfficeError {
  if (opts.aborted) return new FeishuOfficeError("cancelled");
  const transient = (detail?: ErrorDetail): FeishuOfficeError =>
    opts.writing ? new FeishuOfficeError("unknown", detail) : new FeishuOfficeError("unavailable", detail);
  const envelope = parseJsonObject(stderr);
  const err = envelope?.error && typeof envelope.error === "object" && !Array.isArray(envelope.error)
    ? envelope.error as Record<string, unknown> : undefined;
  if (err && typeof err.type === "string") {
    const type = err.type;
    const subtype = typeof err.subtype === "string" ? err.subtype : "";
    const missingScopes = Array.isArray(err.missing_scopes)
      ? err.missing_scopes.filter((s): s is string => typeof s === "string" && s.length > 0 && s.length <= 128).slice(0, 20)
      : [];
    if (type === "validation") return new FeishuOfficeError("invalid");
    if (type === "authentication") {
      if (subtype === "refresh_server_error") return transient();
      return new FeishuOfficeError("unauthorized");
    }
    if (type === "config") {
      return new FeishuOfficeError(subtype === "not_configured" ? "unconfigured" : "unauthorized");
    }
    if (type === "authorization") {
      if (["missing_scope", "token_scope_insufficient", "app_scope_not_applied"].includes(subtype))
        return new FeishuOfficeError("denied", "scope", missingScopes);
      if (subtype === "user_unauthorized") return new FeishuOfficeError("unauthorized");
      if (subtype === "app_disabled" || subtype === "app_unavailable")
        return new FeishuOfficeError("denied", "app");
      return new FeishuOfficeError("denied", "resource");
    }
    if (type === "api") {
      if (subtype === "conflict") return new FeishuOfficeError("conflict");
      if (["invalid_parameters", "not_found", "already_exists",
        "feature_not_available", "ownership_mismatch", "failed_precondition"].includes(subtype))
        return new FeishuOfficeError("invalid");
      if (subtype === "cross_tenant" || subtype === "cross_brand")
        return new FeishuOfficeError("denied", "resource");
      return transient(subtype === "timeout" || info.timedOut ? "timeout" : undefined);
    }
    if (type === "network" || type === "internal") {
      return transient(subtype === "timeout" || info.timedOut ? "timeout" : undefined);
    }
    if (type === "policy") {
      if (opts.writing && subtype === "content_safety") return new FeishuOfficeError("unknown", "policy");
      return new FeishuOfficeError("denied", "policy");
    }
    if (type === "confirmation") return new FeishuOfficeError("invalid");
    return transient(info.timedOut ? "timeout" : undefined);
  }

  const out = parseJsonObject(stdout);
  const outData = out?.data && typeof out.data === "object" && !Array.isArray(out.data)
    ? out.data as Record<string, unknown> : undefined;
  // Partial-failure or non-envelope failure on a write never gets a blind retry.
  if (out && (out.ok === false || outData?.result === "failed")) {
    return opts.writing ? new FeishuOfficeError("unknown", "partial") : transient();
  }
  // exit 2 without a structured envelope can be a CLI panic after the write
  // was handed off; never turn that into a definite rejection on writes.
  if (info.code === 2) return opts.writing ? new FeishuOfficeError("unknown") : new FeishuOfficeError("invalid");
  return transient(info.timedOut ? "timeout" : undefined);
}

async function runRaw(executable: string, args: string[], env: NodeJS.ProcessEnv, cwd: string,
  signal: AbortSignal, opts: { timeoutMs: number; stdin?: string }) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; enoent: boolean }>((resolve) => {
    const inner = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      inner.abort();
    }, opts.timeoutMs);
    const combined = AbortSignal.any([signal, inner.signal]);
    let child;
    try {
      child = execFile(executable, args, {
        env, cwd, windowsHide: true, signal: combined, killSignal: "SIGKILL",
        maxBuffer: 32 * 1024 * 1024, encoding: "utf8",
      }, (error, stdout, stderr) => {
        clearTimeout(timer);
        const err = error as (Error & { code?: string | number | null }) | null;
        resolve({
          code: typeof err?.code === "number" ? err.code : (err ? null : 0),
          stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), timedOut,
          enoent: err?.code === "ENOENT",
        });
      });
    } catch {
      clearTimeout(timer);
      resolve({ code: null, stdout: "", stderr: "", timedOut, enoent: true });
      return;
    }
    if (child.stdin) {
      child.stdin.on("error", () => { /* swallow EPIPE when the child exits early */ });
      try { child.stdin.end(opts.stdin ?? ""); } catch { /* ignore closed stdin */ }
    }
  });
}

async function runCli(executable: string, args: string[], dirs: OfficeDirs, env: NodeJS.ProcessEnv,
  signal: AbortSignal, opts: { writing: boolean; timeoutMs?: number; stdin?: string }) {
  const result = await runRaw(executable, args, env, dirs.cwd, signal, { timeoutMs: opts.timeoutMs ?? 30_000, stdin: opts.stdin });
  if (signal.aborted) throw new FeishuOfficeError("cancelled");
  if (result.enoent) throw new FeishuOfficeError("missing");
  if (result.code !== 0) {
    throw mapOfficeError(result.stderr, result.stdout,
      { code: result.code, timedOut: result.timedOut }, { writing: opts.writing, aborted: false });
  }
  return result.stdout;
}

const NATIVE_MAGIC: Record<string, number[][]> = {
  linux: [[0x7f, 0x45, 0x4c, 0x46]],
  win32: [[0x4d, 0x5a]],
  darwin: [
    [0xcf, 0xfa, 0xed, 0xfe], [0xce, 0xfa, 0xed, 0xfe],
    [0xfe, 0xed, 0xfa, 0xcf], [0xfe, 0xed, 0xfa, 0xce],
    [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbf], [0xbe, 0xba, 0xfe, 0xca],
  ],
};

export async function isNativeBinary(file: string, platform: string = process.platform): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    const fd = await open(file, "r");
    try {
      const buffer = Buffer.alloc(4);
      const { bytesRead } = await fd.read(buffer, 0, 4, 0);
      if (bytesRead < 4) return false;
      const magic = NATIVE_MAGIC[platform] ?? [];
      return magic.some(sig => sig.every((b, i) => buffer[i] === b));
    } finally {
      await fd.close();
    }
  } catch { return false; }
}

// Resolve the native binary directly. Executing npm's scripts/run.js or .cmd
// launcher would orphan the Go child when we abort or time out execFile.
export async function resolveFeishuBinary(pathEnv: string = process.env.PATH ?? "",
  platform: string = process.platform): Promise<string> {
  const name = platform === "win32" ? "lark-cli.exe" : "lark-cli";
  const checked = new Set<string>();
  const check = async (candidate: string): Promise<string | undefined> => {
    try {
      const real = await realpath(candidate);
      if (checked.has(real)) return undefined;
      checked.add(real);
      if (path.basename(real) === name && await isNativeBinary(real, platform)) return real;
      if (path.basename(real) === "run.js") {
        const target = await realpath(path.resolve(path.dirname(real), "..", "bin", name));
        if (await isNativeBinary(target, platform)) return target;
      }
    } catch { /* try next layout */ }
    return;
  };
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    for (const candidate of [
      path.join(dir, name),
      path.resolve(dir, "node_modules", "@larksuite", "cli", "bin", name),
      path.resolve(dir, "..", "lib", "node_modules", "@larksuite", "cli", "bin", name),
    ]) {
      const found = await check(candidate);
      if (found) return found;
    }
  }
  throw new FeishuOfficeError("missing");
}

export function isSupportedVersion(raw: string) {
  const match = /^lark-cli version (\d+)\.(\d+)\.(\d+)/m.exec(raw.trim());
  if (!match) return;
  const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
  if (major !== 1 || (minor === 0 && patch < 101)) return;
  return `${major}.${minor}.${patch}`;
}

async function readVersion(executable: string, signal: AbortSignal) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH ?? "" };
  const result = await runRaw(executable, ["--version"], env, path.dirname(executable), signal, { timeoutMs: 10_000 });
  if (signal.aborted) throw new FeishuOfficeError("cancelled");
  const version = result.code === 0 && !result.timedOut ? isSupportedVersion(result.stdout) : undefined;
  if (!version) throw new FeishuOfficeError("version");
  return version;
}

function readProfile(dirs: OfficeDirs) {
  try {
    const raw = JSON.parse(readFileSync(path.join(dirs.config, "config.json"), "utf8"));
    const apps = Array.isArray(raw?.apps) ? raw.apps : [];
    return apps.find((a: Record<string, unknown>) => a && a.name === PROFILE) as Record<string, unknown> | undefined;
  } catch { return; }
}

function readSecretHash(dirs: OfficeDirs) {
  try {
    const raw = JSON.parse(readFileSync(path.join(dirs.config, "mira-office.meta.json"), "utf8"));
    return typeof raw?.secretHash === "string" ? raw.secretHash : undefined;
  } catch { return; }
}

async function ensureConfigured(executable: string, dirs: OfficeDirs, env: NodeJS.ProcessEnv, appId: string,
  domain: "feishu" | "lark", secret: string, signal: AbortSignal, force = false, identity: "bot" | "user" = "user") {
  const secretHash = sha256(secret);
  const existing = readProfile(dirs);
  const needsInit = force || !existing || existing.appId !== appId ||
    existing.brand !== domain || readSecretHash(dirs) !== secretHash;
  if (needsInit) {
    try {
      await runCli(executable,
        ["config", "init", `--app-id=${appId}`, "--app-secret-stdin", `--brand=${domain}`,
          "--name=mira-office", `--profile=${PROFILE}`],
        dirs, env, signal, { writing: false, timeoutMs: 30_000, stdin: secret + "\n" });
    } catch (error) {
      // config init saves local credentials before its network probe. Clean this
      // isolated profile on failure so no half-configured profile is reused.
      const cleanupSignal = AbortSignal.timeout(10_000);
      await runRaw(executable, ["config", "remove", `--profile=${PROFILE}`], env, dirs.cwd, cleanupSignal,
        { timeoutMs: 10_000 }).catch(() => undefined);
      try { rmSync(path.join(dirs.config, "mira-office.meta.json"), { force: true }); } catch { /* ignore */ }
      throw error instanceof FeishuOfficeError ? error :
        new FeishuOfficeError(error instanceof Error && error.name === "AbortError" ? "cancelled" : "unavailable");
    }
    writeFileSync(path.join(dirs.config, "mira-office.meta.json"), JSON.stringify({ secretHash }), { mode: 0o600 });
  }
  // Personal and bot profiles have separate HOME, config and keychain directories.
  if (identity === "bot" && !needsInit && existing?.strictMode === identity && existing.defaultAs === identity) return;
  await runCli(executable, ["config", "strict-mode", identity, `--profile=${PROFILE}`],
    dirs, env, signal, { writing: false });
  await runCli(executable, ["config", "default-as", identity, `--profile=${PROFILE}`],
    dirs, env, signal, { writing: false });
}

function botCredentials(grantId: string) {
  try {
    const settings = feishuBotSettings(grantId);
    if (!settings.enabled || !settings.appId || !settings.appSecret) throw new FeishuOfficeError("unauthorized");
    return settings;
  } catch (error) {
    if (error instanceof FeishuOfficeError) throw error;
    throw new FeishuOfficeError("unauthorized");
  }
}

export const botProfileId = (id: string) => "bot/" + id;

export async function openBotCli(id: string, connection: AbortSignal) {
  const executable = await resolveFeishuBinary();
  await readVersion(executable, connection);
  const dirs = officeDirs(botProfileId(id));
  const env = cleanOfficeEnv(dirs);
  const inspect = (...args: string[]) => runCli(executable, args, dirs, env, connection, { writing: false });
  const catalog = await loadCatalog(args => inspect(...args), "bot");
  let configured: Promise<void> | undefined;
  async function prepare() {
    const app = botCredentials(id);
    configured ??= ensureConfigured(executable, dirs, env, app.appId, app.domain, app.appSecret, connection, false, "bot")
      .catch(error => { configured = undefined; throw error; });
    await configured;
  }
  return {
    catalog,
    async describe(method: string) {
      const entry = catalog.get(method);
      if (!entry) throw new FeishuOfficeError("invalid");
      if (!method.includes(".+") || entry.flags) return entry;
      const parts = entry.method.split(".");
      const help = await inspect(...parts, "--help");
      // --dry-run validation is the official source for required shortcut flags.
      // It needs the isolated bot profile, which prepare() configures.
      await prepare();
      const dry = await runRaw(executable, [...parts, "--dry-run", `--profile=${PROFILE}`],
        env, dirs.cwd, connection, { timeoutMs: 20_000 });
      const detail = shortcutSpec(entry, help, "bot", readProfile(dirs)?.strictMode === "bot",
        requiredShortcutFlags(dry.stdout, dry.stderr));
      await enrichFlagSchemas(detail, args => inspect(...args));
      catalog.set(method, detail);
      return detail;
    },
    prepare,
    async call(command: BotCommand, writing: boolean, signal: AbortSignal) {
      const stdout = await runCli(executable, [...command.args, `--profile=${PROFILE}`], dirs, env, signal,
        { writing, stdin: command.stdin });
      const envelope = parseJsonObject(stdout);
      const data = envelope?.data;
      const result = (data as Data | null)?.result;
      if (envelope?.ok !== true || (envelope.identity && envelope.identity !== "bot") ||
          data === undefined || result === "failed" || result === "partial_success")
        throw new FeishuOfficeError(writing ? "unknown" : "unavailable", "partial");
      return data;
    },
  };
}

function officeEnvelopeData(stdout: string, writing: boolean): Data {
  const envelope = parseJsonObject(stdout);
  if (!envelope || envelope.ok !== true || !envelope.data ||
      typeof envelope.data !== "object" || Array.isArray(envelope.data)) {
    throw writing ? new FeishuOfficeError("unknown", "partial") : new FeishuOfficeError("unavailable");
  }
  const inner = envelope.data as Data;
  const resultTag = typeof inner.result === "string" ? inner.result.trim().toLowerCase() : "";
  if (resultTag === "failed" || (writing && resultTag === "partial_success")) {
    throw writing ? new FeishuOfficeError("unknown", "partial") : new FeishuOfficeError("unavailable");
  }
  return inner;
}

// Official composite-flag schemas come from the CLI itself (--print-schema).
// Called on demand from describe(); a missing/unsupported print-schema keeps
// the help-derived parameter shape.
export async function enrichFlagSchemas(entry: Entry, run: (args: string[]) => Promise<string>): Promise<void> {
  if (!entry.flags || !entry.method.includes(".+")) return;
  const parts = entry.method.split(".");
  let names: string[] = [];
  try {
    const intro = JSON.parse(await run([...parts, "--print-schema"])) as { introspectable_flags?: unknown };
    if (Array.isArray(intro.introspectable_flags))
      names = intro.introspectable_flags.filter((name): name is string => typeof name === "string");
  } catch (error) {
    console.warn("[feishu-office] shortcut schema introspection unavailable", {
      method: entry.method, error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  const options = (entry.input as { properties?: { options?: { properties?: Record<string, unknown> } } })
    .properties?.options;
  if (!options?.properties) return;
  for (const name of names) {
    if (!entry.flags.has(name)) continue;
    try {
      const schema = JSON.parse(await run([...parts, "--print-schema", "--flag-name", name])) as unknown;
      if (schema && typeof schema === "object" && !Array.isArray(schema)) options.properties[name] = schema;
    } catch (error) {
      // Keep the help-derived parameter shape, but leave a trace for diagnosis.
      console.warn("[feishu-office] flag schema unavailable", {
        method: entry.method, flag: name, error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

// The installed CLI's own top-level help names the business domains; each
// domain's help lists its shortcuts. No domain or command allowlist is kept
// here. Messaging and chat history stay with the host (channel_send /
// channel_history), so the `im` shortcut domain is not part of the office catalog.
const HOST_OWNED_SHORTCUT_DOMAINS = new Set(["im"]);
export async function loadCatalog(inspect: (args: string[]) => Promise<string>, identity: CatalogIdentity): Promise<BotCatalog> {
  const [schema, rootHelp] = await Promise.all([inspect(["schema"]), inspect(["--help"])]);
  const catalog = parseBotCatalog(schema, identity);
  const domains = parseDomainNames(rootHelp).filter(domain => !HOST_OWNED_SHORTCUT_DOMAINS.has(domain));
  if (!domains.length) console.warn("[feishu-office] no business domains found in CLI help");
  const helps = await Promise.all(domains.map(domain => inspect([domain, "--help"]).catch(error => {
    console.warn("[feishu-office] domain help unavailable", {
      domain, error: error instanceof Error ? error.message : String(error),
    });
    return "";
  })));
  domains.forEach((domain, i) => { if (helps[i]) addShortcuts(catalog, domain, helps[i]); });
  // The same official guide applies to the domain's standard methods.
  const guides = new Map(domains.map((domain, i) => [domain, /skills read ([a-z0-9-]+)/.exec(helps[i] ?? "")?.[1]]));
  for (const entry of catalog.values()) {
    const guide = guides.get(entry.method.split(".")[0]!);
    if (guide && !entry.guide) entry.guide = guide;
  }
  return catalog;
}

export async function localOfficeCli(grantId: string, signal: AbortSignal): Promise<FeishuOfficeCli> {
  const initial = botCredentials(grantId);
  const appId = initial.appId, domain = initial.domain, secretHash = sha256(initial.appSecret);
  const executable = await resolveFeishuBinary();
  const version = await readVersion(executable, signal);
  const dirs = officeDirs(grantId);
  const env = cleanOfficeEnv(dirs);
  let secret: string | undefined = initial.appSecret;
  await ensureConfigured(executable, dirs, env, appId, domain, secret, signal);
  secret = undefined;

  const configured = () => {
    try {
      const now = botCredentials(grantId);
      return now.appId === appId && now.domain === domain && sha256(now.appSecret) === secretHash;
    } catch { return false; }
  };
  let catalogPromise: Promise<BotCatalog> | undefined;
  const loadPersonalCatalog = () => {
    // Do not cache a rejection: a transient CLI failure must not disable the
    // personal catalog until the grant is reconnected.
    catalogPromise ??= loadCatalog(args => runCli(executable, args, dirs, env, signal, { writing: false }), "user")
      .catch(error => { catalogPromise = undefined; throw error; });
    return catalogPromise;
  };

  return {
    version,
    current: () => configured(),
    async verify(verifySignal: AbortSignal): Promise<Principal> {
      if (!configured()) throw new FeishuOfficeError("unauthorized");
      const stdout = await runCli(executable, ["auth", "status", "--json", "--verify", `--profile=${PROFILE}`],
        dirs, env, verifySignal, { writing: false });
      const status = parseJsonObject(stdout);
      if (!status) throw new FeishuOfficeError("unavailable");
      if (status.appId !== appId) throw new FeishuOfficeError("mismatch");
      const identities = status.identities && typeof status.identities === "object"
        ? status.identities as Record<string, unknown> : undefined;
      const u = identities?.user && typeof identities.user === "object"
        ? identities.user as Record<string, unknown> : undefined;
      if (u && u.available === true && u.verified === true && typeof u.openId === "string" && u.openId) {
        if (!configured()) throw new FeishuOfficeError("unauthorized");
        const scopes = new Set(typeof u.scope === "string" ? u.scope.split(/\s+/).filter(Boolean) : []);
        return { appId, openId: u.openId, domain, scopes };
      }
      if (u?.error && typeof u.error === "object" && !Array.isArray(u.error)) {
        throw mapOfficeError(JSON.stringify({ ok: false, error: u.error }), "", { code: 3 },
          { writing: false, aborted: verifySignal.aborted });
      }
      if (u?.status === "verify_failed") throw new FeishuOfficeError("unavailable");
      if (u?.status === "not_configured") throw new FeishuOfficeError("unconfigured");
      throw new FeishuOfficeError("unauthorized");
    },
    async call(method: Method, data: Data, callSignal: AbortSignal): Promise<Data> {
      if (!configured()) throw new FeishuOfficeError("unauthorized");
      const writing = method === "base.record-update" || method === "docs.update";
      const { args, stdin } = buildOfficeArgv(method, data);
      const stdout = await runCli(executable, args, dirs, env, callSignal, { writing, stdin, timeoutMs: 30_000 });
      return officeEnvelopeData(stdout, writing);
    },
    // Shared dynamic catalog: the same official schema/help discovery as the
    // bot identity, resolved against this grant's own isolated profile.
    catalog: loadPersonalCatalog,
    async describe(method: string) {
      const entries = await loadPersonalCatalog();
      const entry = entries.get(method);
      if (!entry) throw new FeishuOfficeError("invalid");
      if (!method.includes(".+") || entry.flags) return entry;
      const parts = entry.method.split(".");
      const inspect = (...args: string[]) => runCli(executable, args, dirs, env, signal, { writing: false });
      const help = await inspect(...parts, "--help");
      const dry = await runRaw(executable, [...parts, "--dry-run", `--profile=${PROFILE}`],
        env, dirs.cwd, signal, { timeoutMs: 20_000 });
      const detail = shortcutSpec(entry, help, "user", readProfile(dirs)?.strictMode === "user",
        requiredShortcutFlags(dry.stdout, dry.stderr));
      await enrichFlagSchemas(detail, args => runCli(executable, args, dirs, env, signal, { writing: false }));
      entries.set(method, detail);
      return detail;
    },
    async callCommand(command: BotCommand, writing: boolean, callSignal: AbortSignal): Promise<Data> {
      if (!configured()) throw new FeishuOfficeError("unauthorized");
      const stdout = await runCli(executable, [...command.args, `--profile=${PROFILE}`],
        dirs, env, callSignal, { writing, stdin: command.stdin, timeoutMs: 30_000 });
      return officeEnvelopeData(stdout, writing);
    },
  };
}

export function isOfficeVerificationUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 2048) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    return ["feishu.cn", "larksuite.com", "larkoffice.com"].some(domain => host === domain || host.endsWith("." + domain));
  } catch { return false; }
}

export interface FeishuDeviceLogin {
  verificationUrl: string;
  expiresIn: number;
  complete(signal: AbortSignal): Promise<void>;
}

export async function startDeviceLogin(grantId: string, signal: AbortSignal): Promise<FeishuDeviceLogin> {
  const initial = botCredentials(grantId);
  const executable = await resolveFeishuBinary();
  await readVersion(executable, signal);
  const dirs = officeDirs(grantId);
  const env = cleanOfficeEnv(dirs);
  await ensureConfigured(executable, dirs, env, initial.appId, initial.domain, initial.appSecret, signal, true);
  const stdout = await runCli(executable,
    ["auth", "login", `--scope=${OFFICE_SCOPES.join(" ")}`, "--no-wait", "--json", `--profile=${PROFILE}`],
    dirs, env, signal, { writing: false, timeoutMs: 30_000 });
  const payload = parseJsonObject(stdout);
  if (!payload || !isOfficeVerificationUrl(payload.verification_url) ||
      typeof payload.device_code !== "string" || !payload.device_code || payload.device_code.length > 512) {
    throw new FeishuOfficeError("unavailable");
  }
  const verificationUrl = payload.verification_url;
  const deviceCode = payload.device_code;
  const expiresIn = typeof payload.expires_in === "number" && payload.expires_in > 0
    ? Math.min(Math.floor(payload.expires_in), 600) : 300;
  return {
    verificationUrl,
    expiresIn,
    async complete(completeSignal: AbortSignal) {
      const result = await runRaw(executable,
        ["auth", "login", `--device-code=${deviceCode}`, "--json", `--profile=${PROFILE}`],
        env, dirs.cwd, completeSignal, { timeoutMs: Math.max(30_000, expiresIn * 1000 + 15_000) });
      if (completeSignal.aborted) throw new FeishuOfficeError("cancelled");
      if (result.code === 0 && !result.timedOut) return;
      // Partial-scope success: the token is stored and stdout carries
      // authorization_complete with exit 3 and empty stderr.
      const out = parseJsonObject(result.stdout);
      if (out?.event === "authorization_complete" && typeof out.user_open_id === "string" && out.user_open_id) return;
      const envErr = parseJsonObject(result.stderr)?.error;
      if (envErr && typeof envErr === "object" && (envErr as Record<string, unknown>).subtype === "access_denied") {
        throw new FeishuOfficeError("denied", "policy");
      }
      throw mapOfficeError(result.stderr, result.stdout,
        { code: result.code, timedOut: result.timedOut }, { writing: false, aborted: false });
    },
  };
}

// Best-effort full revoke for an isolated grant profile. Runs on a fresh short
// timeout (never the revoked run's aborted signal) and removes the local
// isolated directories even when the binary is already uninstalled.
export async function revokeOfficeProfile(grantId: string): Promise<void> {
  const root = path.join(resolveAppDataStorageRoot(), "feishu-office", sha256(grantId).slice(0, 32));
  if (grantId.startsWith("bot/") && !existsSync(root)) return;
  let cleanRoot: string;
  try { cleanRoot = assertOfficeRoot(root); } catch { return; }
  const full: OfficeDirs = {
    root: cleanRoot,
    config: path.join(cleanRoot, "config"),
    data: path.join(cleanRoot, "data"),
    home: path.join(cleanRoot, "home"),
    cwd: cleanRoot,
  };
  try {
    const executable = await resolveFeishuBinary();
    const env = cleanOfficeEnv(full);
    for (const args of [["auth", "logout", "--json", `--profile=${PROFILE}`], ["config", "remove", `--profile=${PROFILE}`]]) {
      await runRaw(executable, args, env, full.cwd, AbortSignal.timeout(10_000), { timeoutMs: 10_000 });
    }
  } catch { /* binary missing or offline: local isolated files are still removed */ }
  try { rmSync(cleanRoot, { force: true, recursive: true, maxRetries: 3 }); } catch { /* best effort */ }
}
