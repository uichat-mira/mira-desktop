import { z } from "zod";
import { FeishuOfficeError, type Data } from "./cli";

const riskSchema = z.enum(["read", "write", "high-risk-write"]);
export type BotRisk = z.infer<typeof riskSchema>;
export type CatalogIdentity = "bot" | "user";
export type Entry = {
  method: string;
  description: string;
  risk: BotRisk;
  input: Data;
  scopes?: string[];
  requiredScopes?: string[];
  flags?: Map<string, string>;
  // Official skill name referenced by the domain help ("Domain guide: lark-cli
  // skills read <name>"), carried so the model can ask for that guidance.
  guide?: string;
};
export type BotCatalog = Map<string, Entry>;
export type BotCommand = { args: string[]; stdin?: string };

const typed = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_]* [a-z][a-z0-9_.]* [a-z][a-z0-9_]*$/),
  description: z.string(),
  inputSchema: z.object({
    properties: z.record(z.string(), z.unknown()),
    required: z.array(z.string()).optional(),
  }),
  _meta: z.object({
    risk: riskSchema,
    access_tokens: z.array(z.string()),
    scopes: z.array(z.string()).optional(),
    required_scopes: z.array(z.string()).optional(),
  }),
});

// Messaging and chat history belong to the host for both identities: channel_send
// (#712) delivers outbound messages and channel_history (#724) reads history
// under the current binding/audience. The office catalog therefore exposes no
// `im` operation at all, read or write, so the dynamic path cannot become a
// cross-audience history or bypass-messaging shortcut.
export const HOST_OWNED_DOMAINS = new Set(["im"]);
// MPC-05 channel_send/channel_history own outbound message delivery. The bot
// office catalog must not expose message send/edit/recall/urgent/forward
// operations; local file carriers also need the host's attachment protocol.
const messageMutations = new Set([
  "im messages delete", "im messages forward", "im messages merge_forward", "im messages patch",
  "im messages urgent_app", "im messages urgent_phone", "im messages urgent_sms", "im threads forward",
]);
const messageOperation = (name: string, risk: BotRisk) =>
  messageMutations.has(name) || (risk !== "read" && name.startsWith("im messages "));
export function parseBotCatalog(raw: string, identity: CatalogIdentity = "bot"): BotCatalog {
  const catalog: BotCatalog = new Map();
  for (const row of JSON.parse(raw)) {
    const result = typed.safeParse(row);
    if (!result.success) continue;
    const { name, description, inputSchema, _meta } = result.data;
    if (!_meta.access_tokens.includes(identity) || messageOperation(name, _meta.risk)) continue;
    if (HOST_OWNED_DOMAINS.has(name.split(" ")[0]!)) continue;
    const { params, data } = inputSchema.properties;
    if (Object.keys(inputSchema.properties).some(k => !["params", "data", "yes"].includes(k))) continue;
    const method = name.replaceAll(" ", ".");
    catalog.set(method, {
      method, description, risk: _meta.risk, scopes: _meta.scopes, requiredScopes: _meta.required_scopes,
      input: { type: "object", properties: { params, data }, required: inputSchema.required?.filter(k => k !== "yes") },
    });
  }
  if (!catalog.size) throw new FeishuOfficeError("version");
  return catalog;
}

// Domains are whatever the installed CLI's own top-level help declares; there
// is no business-domain allowlist here. Shortcuts are listed by the domain
// help and their risk/flags are resolved only on demand.
export function parseDomainNames(help: string): string[] {
  const lines = help.split("\n");
  const start = lines.findIndex(line => /^Lark domains:\s*$/.test(line));
  if (start < 0) return [];
  const names: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) break;
    const match = /^ {2}([a-z][a-z0-9_-]*)\s/.exec(line);
    if (match) names.push(match[1]);
  }
  return names;
}
export function addShortcuts(catalog: BotCatalog, domain: string, help: string) {
  // The domain help names the official skill that carries its task guidance.
  const guide = /skills read ([a-z0-9-]+)/.exec(help)?.[1];
  for (const [, name, description] of help.matchAll(/^\s+\+([a-z0-9-]+)[ \t]+(.+)$/gm)) {
    const method = domain + ".+" + name;
    // Shortcuts are not executable until their own help supplies the risk.
    catalog.set(method, { method, description, risk: "write", input: {}, ...(guide ? { guide } : {}) });
  }
}

const cliOptions = new Set(["as", "format", "dry-run", "help", "yes", "output", "overwrite", "profile", "jq", "file", "input", "print-schema", "flag-name"]);
// pflag prints the official type name (or, for custom values, an example
// placeholder such as `A1:F10`, `--sheet-name`, `[[{cell},...],...]`) after one
// space; boolean flags print no placeholder and the description starts after
// the alignment padding. `strings` is cobra's StringSlice.
const flagTypes = new Map<string, string>([
  ["string", "string"], ["stringArray", "stringArray"], ["strings", "stringArray"],
  ["int", "int"], ["int64", "int"], ["float", "float64"], ["float64", "float64"],
  ["reference_map", "reference_map"], ["duration", "string"],
]);
function flagType(token: string): string {
  const known = flagTypes.get(token);
  if (known) return known;
  if (token.startsWith("--")) return "string";  // alias spelling, e.g. --sheet-id --sheet-name
  if (token === "true" || token === "false") return "bool";
  if (/^-?\d+$/.test(token)) return "int";
  return "string";                               // example placeholder (A1:F10, truncation, JSON shape)
}
const schemaType = (type: string) => type === "stringArray" ? { type: "array", items: { type: "string" } }
  : type === "int" ? { type: "integer" } : type === "float64" ? { type: "number" }
  : type === "reference_map" ? { type: "object" } : type === "bool" ? { type: "boolean" } : { type: "string" };
// A flag whose official help describes a local path/file/directory belongs to
// the host's attachment protocol; office calls never carry local paths.
const localPath = /\blocal\b.*\b(?:path|file|dir)/i;
export function shortcutSpec(entry: Entry, help: string, identity: CatalogIdentity = "bot",
  strict = false, required: readonly string[] = []): Entry {
  const risk = riskSchema.safeParse(/^Risk: (\S+)/m.exec(help)?.[1]);
  // Strict profiles hide --as from help but still accept --as=<identity>.
  const identityLine = /^\s+--as\s+string\s+(.+)$/m.exec(help);
  if (!risk.success ||
      (identityLine ? !new RegExp(`\\b${identity}\\b`).test(identityLine[1]) : !strict))
    throw new FeishuOfficeError("version");
  const flags = new Map<string, string>();
  const notes: Data = {};
  for (const line of help.split("\n")) {
    const match = /^\s+--([a-z0-9-]+)(.*)$/.exec(line);
    if (!match) continue;
    const [, key, tail] = match;
    if (cliOptions.has(key)) continue;
    // One space then a placeholder means a value flag; alignment padding
    // (two or more spaces) with no placeholder means a boolean flag.
    const value = /^ (\S+) +(.*)$/.exec(tail);
    const type = value ? flagType(value[1]) : "bool";
    const note = value ? value[2] : tail.trim();
    if (localPath.test(note)) continue;
    flags.set(key, type);
    notes[key] = note.slice(0, 340);
  }
  if (!flags.size) throw new FeishuOfficeError("version");
  const properties: Data = {};
  for (const [key, type] of flags) properties[key] = { ...schemaType(type), description: String(notes[key] ?? "") };
  const requiredOptions = [...new Set(required)].filter(key => flags.has(key));
  return { ...entry, risk: risk.data, flags, input: {
    type: "object", properties: { options: {
      type: "object", properties, ...(requiredOptions.length ? { required: requiredOptions } : {}),
    } },
  } };
}

const aliases: Record<string, string> = {
  文档: "docs", 多维表格: "base", 数据表: "base", 表格: "sheets", 记录: "base", 电子表格: "sheets",
  日历: "calendar", 日程: "calendar", 云盘: "drive", 云空间: "drive", 任务: "task", 知识库: "wiki",
  邮箱: "mail", 邮件: "mail", 群: "im", 会议: "vc", 幻灯片: "slides", 妙记: "minutes", 考勤: "attendance",
};
export function searchCatalog(catalog: BotCatalog, query: string, offset: number) {
  const q = query.trim().toLowerCase();
  // A Chinese domain word narrows to that official domain; it must not discard
  // the other words in the query (e.g. "多维表格 record-batch-create").
  let rest = q;
  let domain: string | undefined;
  for (const [word, target] of Object.entries(aliases)) {
    if (!rest.includes(word)) continue;
    domain ??= target;
    rest = rest.replaceAll(word, " ");
  }
  let action: RegExp | undefined;
  if (/创建|新建|新增|追加/.test(rest)) { action = /create/; rest = rest.replace(/创建|新建|新增|追加/g, " "); }
  else if (/读取|查看|查询/.test(rest)) { action = /get|list|fetch|search/; rest = rest.replace(/读取|查看|查询/g, " "); }
  const words = rest.split(/\s+/).filter(Boolean);
  const base = [...catalog.values()].filter(({ method }) => {
    if (domain && !method.startsWith(domain + ".")) return false;
    if (action && !action.test(method)) return false;
    return true;
  });
  // Extra words narrow the result. Chinese words that match no official text
  // (e.g. "文档 更新" — shortcut descriptions are English) must not empty the
  // domain result: fall back to the domain/action matches for discoverability.
  const narrowed = words.length ? base.filter(({ method, description }) =>
    words.every(word => (method + " " + description).toLowerCase().includes(word))) : base;
  // Only unmatched non-ASCII (Chinese descriptive) words may fall back to the
  // domain result. An unmatched English command name is a real miss.
  const hasLatinWord = words.some(word => /[a-z0-9]/i.test(word));
  const matches = narrowed.length || !words.length ? narrowed : hasLatinWord ? [] : base;
  return { total: matches.length, offset, methods: matches.slice(offset, offset + 20).map(({method,description}) => ({method,description})),
    ...(offset + 20 < matches.length ? { nextOffset: offset + 20 } : {}) };
}

const record = z.record(z.string(), z.unknown());
export const botCall = z.object({
  method: z.string().min(1), params: record.optional(), data: record.optional(), options: record.optional(),
}).strict();
export type BotCall = z.infer<typeof botCall>;
function invalid(): never { throw new FeishuOfficeError("invalid"); }

export function buildBotCommand(entry: Entry, call: BotCall, risk: BotRisk, identity: CatalogIdentity = "bot"): BotCommand {
  if (call.method !== entry.method || entry.risk !== risk) return invalid();
  const args = entry.method.split(".");
  let stdin: string | undefined;
  if (entry.method.includes(".+")) {
    if (!entry.flags || call.params || call.data) return invalid();
    for (const [key, raw] of Object.entries(call.options ?? {})) {
      const type = entry.flags.get(key);
      if (!type) return invalid();
      if (key === "content" && args[0] === "docs") {
        if (typeof raw !== "string") return invalid();
        stdin = raw;
        args.push("--content=-");
        continue;
      }
      if (type === "bool") {
        if (typeof raw !== "boolean") return invalid();
        args.push("--" + key + "=" + String(raw));
        continue;
      }
      const values = type === "stringArray" && Array.isArray(raw) ? raw : [raw];
      for (const value of values) {
        const literal = typeof value === "string" ? value : JSON.stringify(value);
        if (!literal || /^\s*@/.test(literal) || literal.trim() === "-" || literal.includes("\0")) return invalid();
        args.push("--" + key + "=" + literal);
      }
    }
    if (args[0] === "base") args.push("--format=json");
  } else {
    // Resource names may themselves contain dots, e.g. drive.file.comments.list.
    args.splice(1, args.length - 2, args.slice(1, -1).join("."));
    if (call.options) return invalid();
    const carriers = entry.input.properties as Data;
    for (const name of ["params", "data"] as const) {
      const obj = call[name];
      if (obj === undefined) continue;
      if (!carriers[name]) return invalid();
      if (name === "data") {
        args.push("--data=-");
        stdin = JSON.stringify(obj);
      } else args.push("--params=" + JSON.stringify(obj));
    }
  }
  if (risk === "high-risk-write") args.push("--yes");
  args.push("--as=" + identity);
  return { args, stdin };
}

// Availability from official scope declarations: `required_scopes` is a
// conjunction; otherwise `scopes` lists alternatives. No declaration means the
// requirement is unknown (the official CLI reports missing scope on call).
export function scopeAvailability(entry: { scopes?: string[]; requiredScopes?: string[] } | undefined,
  granted: ReadonlySet<string>): "granted" | "missing" | "unknown" {
  if (!entry) return "unknown";
  if (entry.requiredScopes?.length)
    return entry.requiredScopes.every(scope => granted.has(scope)) ? "granted" : "missing";
  if (entry.scopes?.length)
    return entry.scopes.some(scope => granted.has(scope)) ? "granted" : "missing";
  return "unknown";
}
