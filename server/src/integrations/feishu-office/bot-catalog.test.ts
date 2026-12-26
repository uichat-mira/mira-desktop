import { expect, it, vi } from "vitest";
import { addShortcuts, botCall, buildBotCommand, parseBotCatalog, parseDomainNames, searchCatalog, shortcutSpec } from "./bot-catalog";
import { enrichFlagSchemas, loadCatalog, requiredShortcutFlags } from "./cli";
vi.mock("../feishu/bots", () => ({}));

const row = {
  name: "calendar calendars list", description: "List calendars",
  inputSchema: { properties: { params: { type: "object" } } },
  _meta: { risk: "read", access_tokens: ["bot", "user"] },
};
const catalog = parseBotCatalog(JSON.stringify([
  row,
  { ...row, name: "drive file.comments create_v2", inputSchema: { properties: { data: {} } }, _meta: { ...row._meta, risk: "write" } },
  { ...row, name: "im messages forward" }, { ...row, name: "im files create", inputSchema: { properties: { file: {} } } },
  { ...row, name: "calendar events private", _meta: { ...row._meta, access_tokens: ["user"] } },
]));
it("projects only application methods with JSON carriers and preserves dotted resources", () => {
  expect([...catalog.keys()]).toEqual(["calendar.calendars.list", "drive.file.comments.create_v2"]);
  expect(searchCatalog(catalog, "日历", 0).total).toBe(1);
  const entry = catalog.get("drive.file.comments.create_v2")!;
  const args = { method: entry.method, data: { content: "@local" } };
  expect(buildBotCommand(entry, args, "write")).toEqual({
    args: ["drive", "file.comments", "create_v2", "--data=-", "--as=bot"], stdin: JSON.stringify(args.data),
  });
  expect(() => buildBotCommand(entry, args, "read")).toThrow("invalid");
  expect(() => buildBotCommand(entry, { ...args, options: { as: "user" } }, "write")).toThrow("invalid");
  expect(() => botCall.parse({ ...args, profile: "personal" })).toThrow();
});

it("uses help for shortcut arguments and risk, never grants CLI control flags or file indirection", () => {
  const items = new Map();
  addShortcuts(items, "docs", "  +create       Create doc\n  +media-upload  Upload a file\n  +script   Run scripts");
  expect([...items.keys()]).toEqual(["docs.+create", "docs.+media-upload", "docs.+script"]);
  const method = "docs.+create";
  const help = "Risk: write\n      --as string    identity type: user | bot\n      --content string    Body\n      --title string     Title\n      --output string    local file\n";
  const entry = shortcutSpec(items.get(method), help);
  expect(buildBotCommand(entry, { method, options: { content: "@secret", title: "--as=user" } }, "write"))
    .toEqual({ args: ["docs", "+create", "--content=-", "--title=--as=user", "--as=bot"], stdin: "@secret" });
  for (const options of [{ output: "test" }, { title: " @local" }, { as: "user" }, { yes: true }, { profile: "user" }])
    expect(() => buildBotCommand(entry, { method, options }, "write")).toThrow("invalid");
  expect(() => shortcutSpec(items.get(method), help.replace("| bot", ""))).toThrow("version");
  const strict = help.split("\n").filter(line => !line.includes("--as ")).join("\n");
  expect(shortcutSpec(items.get(method), strict, "bot", true).risk).toBe("write");
  expect(() => shortcutSpec(items.get(method), strict)).toThrow("version");
  const high = shortcutSpec(items.get(method), help.replace("Risk: write", "Risk: high-risk-write"));
  expect(() => buildBotCommand(high, { method }, "write")).toThrow("invalid");
  expect(buildBotCommand(high, { method }, "high-risk-write").args).toContain("--yes");
});

it("keeps remaining keywords when a Chinese domain alias matches and keeps Chinese discovery", () => {
  const items = new Map(catalog);
  addShortcuts(items, "base", "  +record-batch-create  Batch create records\n  +base-create  Create a base");
  expect(searchCatalog(items, "多维表格 record-batch-create", 0).methods.map(m => m.method))
    .toEqual(["base.+record-batch-create"]);
  expect(searchCatalog(items, "多维表格 创建", 0).methods.map(m => m.method).sort())
    .toEqual(["base.+base-create", "base.+record-batch-create"]);
  // A Chinese descriptive word that matches no official English description
  // must not empty the domain result.
  expect(searchCatalog(items, "多维表格 更新", 0).total).toBe(searchCatalog(items, "多维表格", 0).total);
  // An unmatched English command name is a real miss, not a fallback to the whole domain.
  expect(searchCatalog(items, "多维表格 no-such-command", 0).total).toBe(0);
});

it("parses strings/bool/int flag types and declares required options from official dry-run output", () => {
  const help = [
    "Risk: read",
    "      --as string                identity type: user | bot",
    "      --record-id strings        record ids",
    "      --limit int                page size",
    "      --all                      include all",
  ].join("\n");
  const items = new Map();
  addShortcuts(items, "base", "  +record-share-link-create  Share link");
  const entry = shortcutSpec(items.get("base.+record-share-link-create"), help, "bot", false, ["record-id"]);
  expect(entry.flags!.get("record-id")).toBe("stringArray");
  expect(entry.flags!.get("all")).toBe("bool");
  const options = (entry.input as { properties: { options: { properties: Record<string, { type: string }>; required: string[] } } }).properties.options;
  expect(options.properties["record-id"]).toMatchObject({ type: "array", items: { type: "string" } });
  expect(options.properties.limit).toMatchObject({ type: "integer" });
  expect(options.properties.all).toMatchObject({ type: "boolean" });
  expect(options.required).toEqual(["record-id"]);
  expect(buildBotCommand(entry, { method: entry.method, options: { "record-id": ["rec1", "rec2"], limit: 5, all: true } }, "read")).toEqual({
    args: ["base", "+record-share-link-create", "--record-id=rec1", "--record-id=rec2", "--limit=5", "--all=true", "--format=json", "--as=bot"],
    stdin: undefined,
  });
});

it("keeps every im operation out of the office catalog for both identities", () => {
  // Messaging and history stay with the host (channel_send #712 / channel_history
  // #724): an office-tool read of chat history would bypass binding/audience.
  const rows = JSON.stringify([
    { ...row, name: "im messages urgent_sms", _meta: { ...row._meta, risk: "write" } },
    { ...row, name: "im messages patch", _meta: { ...row._meta, risk: "write" } },
    { ...row, name: "im messages delete", _meta: { ...row._meta, risk: "high-risk-write" } },
    { ...row, name: "im threads forward", _meta: { ...row._meta, risk: "write" } },
    { ...row, name: "im messages read_users", _meta: { ...row._meta, risk: "read" } },
    { ...row, name: "im messages list", _meta: { ...row._meta, risk: "read" } },
    { ...row, name: "im chats get", _meta: { ...row._meta, risk: "read" } },
    { ...row, name: "calendar calendars list" },
  ]);
  for (const identity of ["bot", "user"] as const) {
    const cat = parseBotCatalog(rows, identity);
    expect([...cat.keys()], identity).toEqual(["calendar.calendars.list"]);
    expect([...cat.keys()].some(key => key.startsWith("im.")), identity).toBe(false);
  }
});

it("reads required shortcut flags only from the official --dry-run validation message", () => {
  const message = JSON.stringify({ ok: false, error: { type: "validation", subtype: "invalid_argument",
    message: 'required flag(s) "base-token", "json", "table-id" not set' } });
  expect(requiredShortcutFlags("", message)).toEqual(["base-token", "json", "table-id"]);
  expect(requiredShortcutFlags("", JSON.stringify({ ok: true, data: {} }))).toEqual([]);
  expect(requiredShortcutFlags("", "not json")).toEqual([]);
});

it("reads business domains from official root help instead of a handwritten domain list", () => {
  const root = [
    "Lark domains:",
    "  docs        Document and content operations",
    "  sheets      Spreadsheet operations",
    "  im          Message and group chat management",
    "",
    "Agent tooling:",
    "  api         Raw HTTP escape hatch",
  ].join("\n");
  expect(parseDomainNames(root)).toEqual(["docs", "sheets", "im"]);
  expect(parseDomainNames("no domains here")).toEqual([]);
});

it("supports the user identity, drops local-file flags and generates --as=user commands", () => {
  const items = new Map();
  addShortcuts(items, "sheets", "  +cells-get  Read cells");
  const help = [
    "Risk: read",
    "      --as string                 identity type: user | bot",
    "      --spreadsheet-token string  spreadsheet token",
    "      --image string              Local image path (PNG)",
    "      --local-dir string          local root directory",
    "      --range string              range",
  ].join("\n");
  const entry = shortcutSpec(items.get("sheets.+cells-get"), help, "user");
  expect(entry.flags!.has("image")).toBe(false);
  expect(entry.flags!.has("local-dir")).toBe(false);
  expect(entry.flags!.has("spreadsheet-token")).toBe(true);
  expect(buildBotCommand(entry, { method: "sheets.+cells-get", options: { "spreadsheet-token": "sht1", range: "A1:B2" } }, "read", "user"))
    .toEqual({ args: ["sheets", "+cells-get", "--spreadsheet-token=sht1", "--range=A1:B2", "--as=user"], stdin: undefined });
  // A bot-only command is not usable as the user identity.
  expect(() => shortcutSpec(items.get("sheets.+cells-get"), "Risk: read\n      --as string   identity type: bot\n      --x string   y", "user"))
    .toThrow("version");
  // Strict user profiles hide --as from help; absence is accepted only then.
  const strict = help.split("\n").filter(line => !line.includes("--as ")).join("\n");
  expect(shortcutSpec(items.get("sheets.+cells-get"), strict, "user", true).risk).toBe("read");
  expect(() => shortcutSpec(items.get("sheets.+cells-get"), strict, "user", false)).toThrow("version");
});

it("discovers a new official domain and command from metadata without production code changes", () => {
  const schema = JSON.stringify([
    { name: "widgets gadgets create", description: "Create gadget",
      inputSchema: { properties: { params: { type: "object" }, data: { type: "object" } } },
      _meta: { risk: "write", access_tokens: ["bot", "user"] } },
  ]);
  const cat = parseBotCatalog(schema, "user");
  addShortcuts(cat, "widgets", "  +gadget-get  Read gadget");
  expect(searchCatalog(cat, "widgets", 0).methods.map(m => m.method).sort())
    .toEqual(["widgets.+gadget-get", "widgets.gadgets.create"]);
  const typed = cat.get("widgets.gadgets.create")!;
  expect(buildBotCommand(typed, { method: typed.method, data: { title: "x" } }, "write", "user"))
    .toEqual({ args: ["widgets", "gadgets", "create", "--data=-", "--as=user"], stdin: JSON.stringify({ title: "x" }) });
  const shortcut = shortcutSpec(cat.get("widgets.+gadget-get")!, "Risk: read\n      --gadget-id string   id", "user", true);
  expect(buildBotCommand(shortcut, { method: shortcut.method, options: { "gadget-id": "g1" } }, "read", "user").args)
    .toEqual(["widgets", "+gadget-get", "--gadget-id=g1", "--as=user"]);
});

it("discovers spreadsheet and drive shortcuts from official metadata for the bot identity", async () => {
  const schema = JSON.stringify([
    { name: "sheets spreadsheets get", description: "Get spreadsheet",
      inputSchema: { properties: { params: { type: "object" }, data: { type: "object" } } },
      _meta: { risk: "read", access_tokens: ["bot", "user"], scopes: ["sheets:spreadsheet:readonly"] } },
  ]);
  const answers: Record<string, string> = {
    "schema": schema,
    "--help": "Lark domains:\n  docs    Docs\n  drive   Drive\n  im      Messages\n  sheets  Sheets\n",
    "docs --help": "  +create  Create doc",
    "drive --help": "  +search  Search Lark docs\n  +download  Download to local",
    "sheets --help": "  +cells-get  Read cells\n  +cells-set  Write cells",
    "im --help": "  +messages-send  Send message",
  };
  const inspect = async (args: string[]) => answers[args.join(" ")] ?? "";
  const cat = await loadCatalog(inspect, "bot");
  expect(cat.has("drive.+search")).toBe(true);
  expect(cat.has("sheets.+cells-get")).toBe(true);
  expect(cat.has("sheets.+cells-set")).toBe(true);
  expect(cat.has("im.+messages-send")).toBe(false);
  expect(searchCatalog(cat, "电子表格", 0).methods.map(m => m.method)).toContain("sheets.+cells-get");
  const help = "Risk: write\n      --as string   identity type: user | bot\n      --spreadsheet-token string   token\n      --range string   range\n      --values string   json";
  const spec = shortcutSpec(cat.get("sheets.+cells-set")!, help, "bot");
  expect(buildBotCommand(spec, { method: "sheets.+cells-set", options: { "spreadsheet-token": "s1", range: "A1", values: "[[1]]" } }, "write").args)
    .toEqual(["sheets", "+cells-set", "--spreadsheet-token=s1", "--range=A1", "--values=[[1]]", "--as=bot"]);
  expect(searchCatalog(cat, "云空间", 0).methods.map(m => m.method)).toContain("drive.+search");
  const searchHelp = "Risk: read\n      --as string   identity type: user | bot\n      --query string   keywords";
  const driveSearch = shortcutSpec(cat.get("drive.+search")!, searchHelp, "bot");
  expect(buildBotCommand(driveSearch, { method: "drive.+search", options: { query: "周报" } }, "read").args)
    .toEqual(["drive", "+search", "--query=周报", "--as=bot"]);
});


// Real lark-cli 1.0.101 help output: flag "type" tokens are sometimes examples or
// alias names (A1:F10, --sheet-name, truncation, [[{cell},...],...]) and must not
// be collapsed into booleans.
const realCellsGetHelp = "Read one or more cell ranges with values, formulas, and optional styles / comments / data validation.\n\nUsage:\n  lark-cli sheets +cells-get [flags]\n\nFlags:\n      --as string                 identity type: user | bot\n      --dry-run                   print request without executing\n      --format string             output format: json (default) | pretty | table | ndjson | csv (default \"json\")\n  -h, --help                      help for +cells-get\n      --include truncation        Comma-separated info categories to include. truncation additionally estimates whether each cell's content is clipped (by row height / col width / font size / wrap) and returns `isRowTruncated` / `isColTruncated` (extra compute; enable only for layout checks or before adjusting row heights / column widths) (value|formula|style|comment|data_validation|conditional_format|truncation)\n  -q, --jq string                 jq expression to filter JSON output\n      --json                      shorthand for --format json\n      --max-chars int             Max output chars per call; default 500000 (safety cap). For a full untruncated read, use --output-path to dump to a file (the cap auto-raises to a bounded 20M chars \u2014 the read path is not streaming, this cap is the memory guard; pass an explicit --max-chars for more); only lower it (e.g. 25000) when you want results inline without a file, paging via has_more. Passing 0 means \"no cap of my own\" and resolves to the same ceiling as leaving the flag alone (500000, or the offload limit with --output-path) \u2014 never down to the tool's smaller omitted-value fallback. (default 500000)\n      --output-path ./out.json    Write the full read result to a local path (e.g. ./out.json); the file holds the data payload as JSON while stdout returns only a small confirmation (output_path, byte count). **When set, the char cap auto-raises to a bounded offload default (20M chars)** rather than unlimited \u2014 the read path is not streaming, so this cap is the memory guard; an explicit --max-chars overrides it. The stdout receipt reports `complete` (and `truncated` plus a warning when the cap was hit), so check it instead of assuming the file holds the whole sheet. Omit it to print to stdout as usual.\n      --range A1:F10              (required) A1 range, e.g. A1:F10 (no sheet prefix \u2014 use `--sheet-id` / `--sheet-name` to select the sheet)\n      --sheet-id --sheet-name     Sheet reference_id \u2014 required: pass this or --sheet-name (exactly one of the two)\n      --sheet-name --sheet-id     Sheet name \u2014 required: pass this or --sheet-id (exactly one of the two)\n      --skip-hidden false         Skip hidden rows and columns; default false\n      --spreadsheet-token --url   Spreadsheet token (XOR with --url)\n      --url --spreadsheet-token   Spreadsheet URL (XOR with --spreadsheet-token)\n\nRisk: read\n";
const realCellsSetHelp = "Write values / formulas / styles / comments / data validation / embed-image to a cell range.\n\nUsage:\n  lark-cli sheets +cells-set [flags]\n\nFlags:\n      --allow-overwrite                              Allow overwriting non-empty cells (default true); set false to error if any target cell is non-empty (default true)\n      --as string                                    identity type: user | bot\n      --cells [[{cell},...],...]                     JSON 2D array [[{cell},...],...]; a bare `--range A1` (or `--start-cell`) is the top-left ANCHOR and this array supplies the extent; a `--range` that states a rectangle (`A1:B2`) BOUNDS the write \u2014 a smaller array narrows it, and a larger one is refused rather than written past the range. Each cell may carry `value` / `formula` / `multiple_values` / `cell_styles` / `note` / `rich_text` (incl. `type=\"embed-image\"` in-cell image). To write selected values into a multi-select dropdown cell, use `multiple_values:[{\"value\":...}]`; do not join multiple options with commas into one `value`. Run `--print-schema` for full fields (supports @file, - reads stdin (one flag per call; use @file for others))\n      --copy-to-range string                         Copy-to range (A1 notation): replicate what --cells wrote into --range (values/formulas/styles, per the fields actually passed) to this range; formula refs auto-shift (C2=B2 -> C3=B3). Write a one-row/one-block template then fill a whole column/area. Supports full rows '3:6', full columns 'C:E', to-col-end 'D3:D', to-row-end 'D3:3', and comma-separated multiple targets like 'C1:D2,E5:F6'.\n      --dry-run                                      print request without executing\n      --flag-name string                             flag whose schema to print (omit to list introspectable flags); used with --print-schema\n      --format string                                output format: json (default) | pretty | table | ndjson | csv (default \"json\")\n  -h, --help                                         help for +cells-set\n  -q, --jq string                                    jq expression to filter JSON output\n      --json                                         shorthand for --format json\n      --print-schema                                 print JSON Schema for a composite flag instead of executing\n      --range --writes                               Write range (A1 notation). XOR with --writes (single region: --range+--cells; multiple regions: --writes)\n      --sheet-id --sheet-name                        Sheet reference_id \u2014 required: pass this or --sheet-name (exactly one of the two); with `--writes` it is the default sheet for items that carry no selector of their own\n      --sheet-name --sheet-id                        Sheet name \u2014 required: pass this or --sheet-id (exactly one of the two); with `--writes` it is the default sheet for items that carry no selector of their own\n      --spreadsheet-token --url                      Spreadsheet token (XOR with --url)\n      --url --spreadsheet-token                      Spreadsheet URL (XOR with --spreadsheet-token)\n      --writes {sheet_name|sheet_id, range, cells}   Multi-region write as a JSON array (up to 100 items), each {sheet_name|sheet_id, range, cells} \u2014 an item going to another sheet carries its own sheet selector (same convention as +batch-update sub-ops and +styles-put items); an item without one falls back to the top-level --sheet-name / --sheet-id. cells has the same shape as `--cells` (2D array; per-cell cell_styles/border_styles allowed). The whole array goes out as ONE batched request (fail-fast; read back to confirm what applied before resending), cross-sheet supported; typical use: fixing formulas scattered across ranges/sheets \u2014 do not assemble a +batch-update operations array for this. XOR with `--range`+`--cells`; range-level uniform styling stays with +styles-put afterwards (supports @file, - reads stdin (one flag per call; use @file for others))\n\nRisk: write\n\nTips:\n    \u2022 Example: lark-cli sheets +cells-set --url <URL> --sheet-name Sheet1 --range A1:B1 --cells '[[{\"value\":\"\u540d\u79f0\"},{\"formula\":\"=SUM(B2:B9)\"}]]'\n    \u2022 --cells is always a 2D array (rows \u00d7 cells), even for one cell: [[{\"value\":\u2026}]].\n    \u2022 Scattered regions (e.g. fixing formulas across ranges/sheets): --writes '[{\"sheet_name\":\u2026,\"range\":\u2026,\"cells\":[[\u2026]]}, \u2026]' \u2014 one batch request (fail-fast, no rollback), sheet selector inside each item.\n";

it("parses real lark-cli 1.0.101 sheets help and builds correct commands", () => {
  const items = new Map();
  addShortcuts(items, "sheets", "  +cells-get  Read cells\n  +cells-set  Write cells");
  const get = shortcutSpec(items.get("sheets.+cells-get")!, realCellsGetHelp, "bot", true);
  expect(get.flags!.get("spreadsheet-token")).toBe("string");
  expect(get.flags!.get("sheet-id")).toBe("string");
  expect(get.flags!.get("sheet-name")).toBe("string");
  expect(get.flags!.get("url")).toBe("string");
  expect(get.flags!.get("range")).toBe("string");
  expect(get.flags!.get("include")).toBe("string");
  expect(get.flags!.get("max-chars")).toBe("int");
  expect(get.flags!.get("skip-hidden")).toBe("bool");
  expect(get.flags!.has("output-path")).toBe(false); // local path stays with the host
  expect(buildBotCommand(get, { method: "sheets.+cells-get",
    options: { "spreadsheet-token": "sht1", "sheet-id": "sh1", range: "A1:F10" } }, "read"))
    .toEqual({ args: ["sheets", "+cells-get", "--spreadsheet-token=sht1", "--sheet-id=sh1", "--range=A1:F10", "--as=bot"], stdin: undefined });
  const set = shortcutSpec(items.get("sheets.+cells-set")!, realCellsSetHelp, "user", true);
  expect(set.flags!.get("cells")).toBe("string");
  expect(set.flags!.get("sheet-id")).toBe("string");
  expect(set.flags!.get("range")).toBe("string");
  expect(set.flags!.get("writes")).toBe("string");
  expect(set.flags!.get("allow-overwrite")).toBe("bool");
  const cells = [[{ value: "x" }]];
  expect(buildBotCommand(set, { method: "sheets.+cells-set",
    options: { "spreadsheet-token": "sht1", "sheet-id": "sh1", range: "A1:B1", cells } }, "write", "user"))
    .toEqual({ args: ["sheets", "+cells-set", "--spreadsheet-token=sht1", "--sheet-id=sh1", "--range=A1:B1",
      "--cells=" + JSON.stringify(cells), "--as=user"], stdin: undefined });
});

it("enriches composite flag parameters from the official --print-schema", async () => {
  const items = new Map();
  addShortcuts(items, "sheets", "  +cells-set  Write cells");
  const entry = shortcutSpec(items.get("sheets.+cells-set")!, realCellsSetHelp, "bot", true);
  const schema = { type: "array", items: { type: "array", items: { type: "object" } } };
  const calls: string[][] = [];
  await enrichFlagSchemas(entry, async args => {
    calls.push(args);
    return args.includes("--flag-name")
      ? JSON.stringify(schema)
      : JSON.stringify({ introspectable_flags: ["cells"], shortcut: "+cells-set" });
  });
  expect(calls).toEqual([
    ["sheets", "+cells-set", "--print-schema"],
    ["sheets", "+cells-set", "--print-schema", "--flag-name", "cells"],
  ]);
  const options = (entry.input as { properties: { options: { properties: Record<string, unknown> } } }).properties.options;
  expect(options.properties.cells).toEqual(schema);
});
