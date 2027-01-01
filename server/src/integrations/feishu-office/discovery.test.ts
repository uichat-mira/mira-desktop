import { describe, expect, it, vi } from "vitest";
import {
  addShortcuts, buildBotCommand, HOST_OWNED_DOMAINS, parseBotCatalog, scopeAvailability, searchCatalog, shortcutSpec,
} from "./bot-catalog";
import { loadCatalog } from "./cli";
vi.mock("../feishu/bots", () => ({}));

/**
 * MPC-24 (adapter layer only): both identities must discover whatever the
 * installed official CLI declares — new domains and commands included — and the
 * dynamic path must not become a shortcut around host boundaries.
 */

const row = {
  name: "calendar calendars list", description: "List calendars",
  inputSchema: { properties: { params: { type: "object" } } },
  _meta: { risk: "read", access_tokens: ["bot", "user"] },
};

describe("MPC-24 official metadata discovery", () => {
  it("discovers a brand-new domain and command for both identities without production changes", async () => {
    const schema = JSON.stringify([
      // A domain Mira has never named anywhere in code.
      { name: "vc meetings create", description: "Create a meeting",
        inputSchema: { properties: { params: { type: "object" }, data: { type: "object" } } },
        _meta: { risk: "write", access_tokens: ["bot", "user"], required_scopes: ["vc:meeting:write"] } },
      { name: "minutes minutes get", description: "Read a minute",
        inputSchema: { properties: { params: { type: "object" } } },
        _meta: { risk: "read", access_tokens: ["bot", "user"] } },
    ]);
    const help = [
      "Lark domains:",
      "  minutes  Minutes",
      "  vc       Video meetings",
    ].join("\n");
    const answers: Record<string, string> = {
      schema,
      "--help": help,
      "minutes --help": "Domain guide: lark-cli skills read lark-minutes\n  +minutes-get  Read minutes",
      "vc --help": "  +meeting-create  Create meeting",
    };
    const inspect = async (args: string[]) => answers[args.join(" ")] ?? "";

    for (const identity of ["bot", "user"] as const) {
      const catalog = await loadCatalog(inspect, identity);
      // Domain comes from the CLI's own help, commands from schema/shortcuts.
      expect(catalog.has("vc.meetings.create"), identity).toBe(true);
      expect(catalog.has("vc.+meeting-create"), identity).toBe(true);
      expect(catalog.has("minutes.minutes.get"), identity).toBe(true);
      expect(catalog.has("minutes.+minutes-get"), identity).toBe(true);
      // Search finds it by domain word and by English name.
      expect(searchCatalog(catalog, "vc", 0).methods.map(item => item.method))
        .toEqual(expect.arrayContaining(["vc.meetings.create", "vc.+meeting-create"]));
      expect(searchCatalog(catalog, "minutes", 0).methods.map(item => item.method))
        .toContain("minutes.+minutes-get");
      // The domain's official guide travels with its entries, on demand only.
      expect(catalog.get("minutes.+minutes-get")?.guide).toBe("lark-minutes");
      expect(catalog.get("minutes.minutes.get")?.guide).toBe("lark-minutes");

      // Parameter shape comes from the official schema, not a Mira table.
      const typed = catalog.get("vc.meetings.create")!;
      expect(typed.input.properties).toMatchObject({ params: expect.anything(), data: expect.anything() });
      expect(buildBotCommand(typed, { method: typed.method, data: { topic: "周会" } }, "write", identity)).toEqual({
        args: ["vc", "meetings", "create", "--data=-", "--as=" + identity],
        stdin: JSON.stringify({ topic: "周会" }),
      });

      // Shortcut parameters and risk come from the official help on demand.
      const shortcutHelp = "Risk: read\n      --as string   identity type: user | bot\n      --minute-token string   token";
      const spec = shortcutSpec(catalog.get("minutes.+minutes-get")!, shortcutHelp, identity, true);
      expect(buildBotCommand(spec, { method: spec.method, options: { "minute-token": "m1" } }, "read", identity).args)
        .toEqual(["minutes", "+minutes-get", "--minute-token=m1", "--as=" + identity]);
    }
  });

  it("keeps the host-owned messaging domain out of both catalogs", async () => {
    const schema = JSON.stringify([
      { ...row, name: "im messages list", _meta: { ...row._meta, risk: "read" } },
      { ...row, name: "im chats get", _meta: { ...row._meta, risk: "read" } },
      { ...row, name: "sheets spreadsheets get", _meta: { ...row._meta, risk: "read" } },
    ]);
    const answers: Record<string, string> = {
      schema,
      "--help": "Lark domains:\n  im      Messages\n  sheets  Sheets\n",
      "im --help": "  +messages-send  Send a message\n  +chat-list  List chats",
      "sheets --help": "  +cells-get  Read cells",
    };
    const inspect = async (args: string[]) => answers[args.join(" ")] ?? "";
    for (const identity of ["bot", "user"] as const) {
      const catalog = await loadCatalog(inspect, identity);
      expect(HOST_OWNED_DOMAINS.has("im")).toBe(true);
      expect([...catalog.keys()].filter(key => key.startsWith("im.")), identity).toEqual([]);
      // Office domains still load normally next to the excluded one.
      expect(catalog.has("sheets.spreadsheets.get"), identity).toBe(true);
      expect(catalog.has("sheets.+cells-get"), identity).toBe(true);
    }
  });

  it("refuses carriers that need local files and CLI control flags, so office calls stay JSON-only", () => {
    const catalog = parseBotCatalog(JSON.stringify([
      // A local-file carrier is not an office JSON operation.
      { ...row, name: "drive files upload_all", inputSchema: { properties: { file: { type: "string" } } } },
      // Control flags must never be exposed as office parameters.
      { ...row, name: "docs docx create", inputSchema: { properties: { params: {}, profile: {} } } },
      { ...row, name: "sheets spreadsheets get", inputSchema: { properties: { params: {} } } },
    ]));
    expect([...catalog.keys()]).toEqual(["sheets.spreadsheets.get"]);

    // Shortcut help that documents a host-owned control flag or a local path is
    // filtered; only the official JSON parameters remain.
    addShortcuts(catalog, "drive", "  +search  Search docs");
    const help = [
      "Risk: read",
      "      --as string        identity type: user | bot",
      "      --query string     keywords",
      "      --output-path file  Write the full result to a local path",
      "      --file string       local file to upload",
    ].join("\n");
    const spec = shortcutSpec(catalog.get("drive.+search")!, help, "bot", true);
    expect([...(spec.flags?.keys() ?? [])].sort()).toEqual(["query"]);
    expect(buildBotCommand(spec, { method: spec.method, options: { query: "周报" } }, "read").args)
      .toEqual(["drive", "+search", "--query=周报", "--as=bot"]);
  });

  it("maps official scope declarations to granted/missing/unknown instead of guessing", () => {
    const granted = new Set(["sheets:spreadsheet:readonly"]);
    expect(scopeAvailability({ requiredScopes: ["sheets:spreadsheet:readonly"] }, granted)).toBe("granted");
    expect(scopeAvailability({ requiredScopes: ["sheets:spreadsheet:readonly", "drive:drive:readonly"] }, granted)).toBe("missing");
    expect(scopeAvailability({ scopes: ["drive:drive:readonly", "sheets:spreadsheet:readonly"] }, granted)).toBe("granted");
    // No official declaration: reported as unknown, never as granted.
    expect(scopeAvailability({}, granted)).toBe("unknown");
    expect(scopeAvailability(undefined, granted)).toBe("unknown");
  });
});
