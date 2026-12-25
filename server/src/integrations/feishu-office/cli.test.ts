import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";
const SECRET = "fs-office-app-secret-never-leak-0123456789";
const APP_ID = "cli_aaaaaaaaaaaaaaaa";
const OPEN_ID = "ou_office_user_001";

const botSettings = vi.hoisted(() => new Map<string, { appId: string; appSecret: string; domain: "feishu" | "lark"; enabled: boolean }>());
vi.mock("../feishu/bots", () => ({
  feishuBotSettings: (id: string) => {
    const row = botSettings.get(id);
    if (!row) throw new Error("bot not found");
    return row;
  },
}));

import {
  FeishuOfficeError, OFFICE_SCOPES, buildOfficeArgv, cleanOfficeEnv, isNativeBinary, isOfficeVerificationUrl,
  isSupportedVersion, localOfficeCli, mapOfficeError, officeDirs, resolveFeishuBinary, revokeOfficeProfile, startDeviceLogin,
} from "./cli";

const root = createTimestampedTestArtifactPath("feishu-office", "cli");
const ctlDir = path.join(root, "fake-ctl");
const logFile = path.join(root, "fake-log.txt");
const binDir = path.join(root, "bin");
const fakeBin = path.join(binDir, "lark-cli");

// The fake CLI is compiled with cc and exercises POSIX mode bits and file handles.
const describePosix = process.platform === "win32" ? describe.skip : describe;

const C_SOURCE = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static char base_dir[4096];

static void compute_base(const char *cfg) {
  char tmp[4096];
  snprintf(tmp, sizeof(tmp), "%s", cfg);
  size_t len = strlen(tmp);
  int slashes = 0;
  for (size_t i = len; i > 0; i--) {
    if (tmp[i-1] == '/') {
      slashes++;
      if (slashes == 3) { tmp[i-1] = '\0'; break; }
    }
  }
  snprintf(base_dir, sizeof(base_dir), "%s", tmp);
}

static void write_hex(FILE *f, const char *buf, size_t n) {
  static const char hex[] = "0123456789abcdef";
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)buf[i];
    fputc(hex[c >> 4], f);
    fputc(hex[c & 15], f);
  }
}

static int read_file(const char *p, char **out) {
  FILE *f = fopen(p, "rb");
  if (!f) return -1;
  fseek(f, 0, SEEK_END);
  long sz = ftell(f);
  fseek(f, 0, SEEK_SET);
  if (sz < 0) sz = 0;
  char *buf = malloc((size_t)sz + 1);
  size_t n = fread(buf, 1, (size_t)sz, f);
  buf[n] = '\0';
  fclose(f);
  *out = buf;
  return (int)n;
}

static int exists_file(const char *p) {
  return access(p, F_OK) == 0;
}

static void ctl_path(char *out, size_t n, const char *name) {
  snprintf(out, n, "%s/fake-ctl/%s", base_dir, name);
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--version") == 0) {
    // readVersion always runs in the executable's directory, on macOS and Linux.
    char *content = NULL;
    int n = read_file("../fake-ctl/version.out", &content);
    if (n >= 0) { fwrite(content, 1, (size_t)n, stdout); free(content); }
    else printf("lark-cli version 1.0.101\n");
    return 0;
  }
  const char *cfg = getenv("LARKSUITE_CLI_CONFIG_DIR");
  if (!cfg) return 90;
  compute_base(cfg);

  int leak = 0;
  const char *sensitive[] = {
    "LARKSUITE_APP_SECRET", "LARKSUITE_CLI_USER_ACCESS_TOKEN", "LARKSUITE_CLI_APP_SECRET",
    "OPENCLAW_TOKEN", "OPENCLAW_CONFIG", "CUSTOM_SECRET_MARKER", "FEISHU_APP_SECRET", NULL
  };
  for (int i = 0; sensitive[i]; i++) if (getenv(sensitive[i])) leak |= 1;

  size_t cap = 65536, in_len = 0;
  char *inbuf = malloc(cap);
  size_t r;
  while ((r = fread(inbuf + in_len, 1, cap - in_len - 1, stdin)) > 0) {
    in_len += r;
    if (in_len + 1024 >= cap) { cap *= 2; inbuf = realloc(inbuf, cap); }
  }
  inbuf[in_len] = '\0';

  char logp[4200];
  snprintf(logp, sizeof(logp), "%s/fake-log.txt", base_dir);
  FILE *lf = fopen(logp, "ab");
  if (lf) {
    fprintf(lf, "C %d %d\n", argc, leak);
    for (int i = 0; i < argc; i++) {
      fprintf(lf, "A ");
      write_hex(lf, argv[i], strlen(argv[i]));
      fputc('\n', lf);
    }
    fprintf(lf, "S ");
    write_hex(lf, inbuf, in_len);
    fprintf(lf, "\nE\n");
    fclose(lf);
  }

  char p[4200];
  if (argc >= 2 && strcmp(argv[1], "config") == 0) {
    if (argc >= 3 && strcmp(argv[2], "init") == 0) {
      ctl_path(p, sizeof(p), "init.fail");
      if (exists_file(p)) {
        char cfgp[4200];
        snprintf(cfgp, sizeof(cfgp), "%s/config.json", cfg);
        FILE *cf = fopen(cfgp, "wb");
        if (cf) { fprintf(cf, "{\"apps\":[{\"name\":\"mira-office\",\"appId\":\"%s\"}]}", "partial"); fclose(cf); }
        fprintf(stderr, "{\"ok\":false,\"error\":{\"type\":\"network\",\"subtype\":\"timeout\"}}\n");
        return 3;
      }
      const char *appId = "", *brand = "feishu";
      for (int i = 0; i < argc; i++) {
        if (strncmp(argv[i], "--app-id=", 9) == 0) appId = argv[i] + 9;
        if (strncmp(argv[i], "--brand=", 8) == 0) brand = argv[i] + 8;
      }
      char cfgp[4200];
      snprintf(cfgp, sizeof(cfgp), "%s/config.json", cfg);
      FILE *cf = fopen(cfgp, "wb");
      if (cf) {
        fprintf(cf, "{\"apps\":[{\"name\":\"mira-office\",\"appId\":\"%s\",\"brand\":\"%s\",\"appSecret\":\"stored\"}]}", appId, brand);
        fclose(cf);
      }
      printf("{\"ok\":true,\"data\":{}}\n");
      return 0;
    }
    if (argc >= 3 && strcmp(argv[2], "remove") == 0) {
      char cfgp[4200];
      snprintf(cfgp, sizeof(cfgp), "%s/config.json", cfg);
      unlink(cfgp);
      printf("{\"ok\":true,\"data\":{}}\n");
      return 0;
    }
    printf("{\"ok\":true,\"data\":{}}\n");
    return 0;
  }

  const char *sub = argc >= 3 ? argv[2] : "";
  char key[256];
  if (strcmp(argv[1], "auth") == 0) snprintf(key, sizeof(key), "auth-%s", sub);
  else snprintf(key, sizeof(key), "%s-%s", argv[1], sub);

  char sleepp[4200];
  ctl_path(sleepp, sizeof(sleepp), "sleep.ms");
  char *sc = NULL;
  if (read_file(sleepp, &sc) >= 0) {
    int ms = atoi(sc);
    free(sc);
    if (ms > 0) usleep((useconds_t)ms * 1000);
  }

  char outp[4200], errp[4200], codep[4200];
  ctl_path(outp, sizeof(outp), key);
  strncat(outp, ".out", sizeof(outp) - strlen(outp) - 1);
  ctl_path(errp, sizeof(errp), key);
  strncat(errp, ".err", sizeof(errp) - strlen(errp) - 1);
  ctl_path(codep, sizeof(codep), key);
  strncat(codep, ".code", sizeof(codep) - strlen(codep) - 1);

  char *content = NULL;
  int n = read_file(outp, &content);
  if (n >= 0) { fwrite(content, 1, (size_t)n, stdout); free(content); content = NULL; }
  else {
    if (strcmp(key, "auth-status") == 0) {
      printf("{\"appId\":\"%s\",\"identities\":{\"user\":{\"status\":\"valid\",\"available\":true,\"verified\":true,\"openId\":\"%s\",\"scope\":\"%s\"}}}\n",
        "cli_aaaaaaaaaaaaaaaa", "ou_office_user_001", "base:table:read base:field:read base:record:read base:record:update docx:document:readonly docx:document:write_only");
    } else if (strcmp(key, "auth-login") == 0) {
      int isWait = 0;
      for (int i = 0; i < argc; i++) if (strcmp(argv[i], "--no-wait") == 0) isWait = 1;
      if (isWait) printf("{\"verification_url\":\"https://open.feishu.cn/open-apis/authen/v1/authorize?client_id=x\",\"device_code\":\"dc_host_secret_99\",\"expires_in\":240}\n");
      else printf("{\"event\":\"authorization_complete\",\"user_open_id\":\"ou_office_user_001\"}\n");
    } else {
      printf("{\"ok\":true,\"data\":{\"echo\":\"%s\"}}\n", key);
    }
  }
  n = read_file(errp, &content);
  if (n >= 0) { fwrite(content, 1, (size_t)n, stderr); free(content); }

  int code = 0;
  char *cc = NULL;
  if (read_file(codep, &cc) >= 0) { code = atoi(cc); free(cc); }
  return code;
}
`;

type Call = { argv: string[]; stdin: string; leak: number };
function calls(): Call[] {
  if (!fs.existsSync(logFile)) return [];
  const lines = fs.readFileSync(logFile, "utf8").split("\n");
  const out: Call[] = [];
  for (let i = 0; i < lines.length;) {
    const head = lines[i++];
    if (!head.startsWith("C ")) continue;
    const [, argcRaw, leakRaw] = head.split(" ");
    const argc = Number(argcRaw);
    const argv: string[] = [];
    for (let j = 0; j < argc; j++) {
      const line = lines[i++] ?? "";
      argv.push(line.startsWith("A ") ? Buffer.from(line.slice(2), "hex").toString("utf8") : "");
    }
    const sline = lines[i++] ?? "";
    out.push({ argv, leak: Number(leakRaw), stdin: sline.startsWith("S ") ? Buffer.from(sline.slice(2), "hex").toString("utf8") : "" });
    i++; // E
  }
  return out;
}
function clearCalls() { fs.rmSync(logFile, { force: true }); }
function setCtl(name: string, content: string) { fs.writeFileSync(path.join(ctlDir, name), content); }
function delCtl(name: string) { fs.rmSync(path.join(ctlDir, name), { force: true }); }
function resetCtl() {
  fs.rmSync(ctlDir, { recursive: true, force: true });
  fs.mkdirSync(ctlDir, { recursive: true });
}

const problemOf = async (fn: () => unknown) => {
  try { await fn(); } catch (e) { return e as FeishuOfficeError; }
  throw new Error("expected rejection");
};

beforeAll(() => {
  if (process.platform === "win32") return;
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(ctlDir, { recursive: true });
  execFileSync("cc", ["-O2", "-x", "c", "-", "-o", fakeBin], { input: C_SOURCE });
  fs.chmodSync(fakeBin, 0o755);
  vi.stubEnv("UI_CHAT_DATABASE_DIR", root);
  vi.stubEnv("PATH", binDir);
  botSettings.set("g1", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
  botSettings.set("g2", { appId: "cli_bbbbbbbbbbbbbbbb", appSecret: "second-secret", domain: "feishu", enabled: true });
});

afterAll(() => {
  vi.unstubAllEnvs();
  if (process.platform === "win32") return;
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describePosix("feishu-office argv, env, version and binary guards", () => {
  it("builds exact official CLI argv for all 7 methods with secrets/content only via stdin where required", () => {
    const tail = ["--format=json", "--profile=mira-office", "--as=user"];
    expect(buildOfficeArgv("base.table-list", { baseToken: "bascn123456", offset: 0, limit: 50 }).args)
      .toEqual(["base", "+table-list", "--base-token=bascn123456", "--offset=0", "--limit=50", ...tail]);
    expect(buildOfficeArgv("base.field-list", { baseToken: "bascn123456", tableId: "tblA1", offset: 2, limit: 20 }).args)
      .toEqual(["base", "+field-list", "--base-token=bascn123456", "--table-id=tblA1", "--offset=2", "--limit=20", ...tail]);
    expect(buildOfficeArgv("base.record-list", {
      baseToken: "bascn123456", tableId: "tblA1", fieldIds: ["fldA", "fldB"],
      filterJson: '{"logic":"and","conditions":[["fldA","==","x"]]}',
      sortJson: '[{"field":"fldB","desc":true}]', offset: 0, limit: 20,
    }).args).toEqual([
      "base", "+record-list", "--base-token=bascn123456", "--table-id=tblA1",
      "--field-id=fldA", "--field-id=fldB",
      '--filter-json={"logic":"and","conditions":[["fldA","==","x"]]}',
      '--sort-json=[{"field":"fldB","desc":true}]', "--offset=0", "--limit=20", ...tail,
    ]);
    expect(buildOfficeArgv("base.record-get", { baseToken: "bascn123456", tableId: "tblA1", recordId: "recA1", fieldIds: ["fldA"] }).args)
      .toEqual(["base", "+record-get", "--base-token=bascn123456", "--table-id=tblA1", "--record-id=recA1", "--field-id=fldA", ...tail]);
    const update = buildOfficeArgv("base.record-update", {
      baseToken: "bascn123456", tableId: "tblA1", recordId: "recA1", fields: { fldA: "new value" },
    });
    expect(update.args).toEqual([
      "base", "+record-batch-update", "--base-token=bascn123456", "--table-id=tblA1",
      '--json={"update_records":{"recA1":{"fldA":"new value"}}}', ...tail,
    ]);
    expect(update.stdin).toBeUndefined();

    expect(buildOfficeArgv("docs.fetch", { docToken: "doxcn123456", detail: "simple" }).args)
      .toEqual(["docs", "+fetch", "--doc=doxcn123456", "--doc-format=markdown", "--detail=simple", ...tail]);
    expect(buildOfficeArgv("docs.fetch", { docToken: "doxcn123456", detail: "with-ids" }).args)
      .toEqual(["docs", "+fetch", "--doc=doxcn123456", "--doc-format=xml", "--detail=with-ids", ...tail]);

    const strReplace = buildOfficeArgv("docs.update", {
      docToken: "doxcn123456", command: "str_replace", revisionId: 7, pattern: "old", content: "new", blockId: "blkShouldDrop",
    });
    expect(strReplace).toEqual({
      args: ["docs", "+update", "--doc=doxcn123456", "--command=str_replace", "--doc-format=markdown",
        "--revision-id=7", "--content=-", "--pattern=old", ...tail],
      stdin: "new",
    });
    const del = buildOfficeArgv("docs.update", { docToken: "doxcn123456", command: "str_replace", revisionId: 8, pattern: "gone" });
    expect(del.stdin).toBe("");
    expect(del.args).toContain("--pattern=gone");
    expect(del.args).not.toContain("--block-id=");

    for (const [command, extra, hasBlock] of [
      ["append", {}, false],
      ["block_insert_after", { blockId: "blk1" }, true],
      ["block_replace", { blockId: "blk2" }, true],
      ["append", { blockId: "blkDrop", pattern: "dropPat" }, false],
    ] as const) {
      const r = buildOfficeArgv("docs.update", { docToken: "doxcn123456", command, revisionId: 9, content: "body text", ...extra });
      expect(r.stdin).toBe("body text");
      expect(r.args).toContain("--content=-");
      expect(r.args.some(a => a === "--pattern=dropPat")).toBe(false);
      expect(r.args.some(a => a.startsWith("--block-id="))).toBe(hasBlock);
    }
  });

  it("strips secret/token/workspace env and isolates HOME and CLI dirs per grant", () => {
    const dirs = officeDirs("env-test-grant");
    const env = cleanOfficeEnv(dirs, {
      PATH: "/usr/bin", HOME: "/home/developer", LARKSUITE_APP_SECRET: SECRET,
      LARKSUITE_CLI_USER_ACCESS_TOKEN: "u-secret-token", LARKSUITE_CLI_APP_SECRET: SECRET,
      OPENCLAW_TOKEN: "oc-secret", OPENCLAW_CONFIG: "/tmp/oc", CUSTOM_SECRET_MARKER: "custom-secret",
      HTTPS_PROXY: "http://127.0.0.1:8080", LANG: "C.UTF-8",
    });
    expect(env.HOME).toBe(dirs.home);
    expect(env.USERPROFILE).toBe(dirs.home);
    expect(env.LARKSUITE_CLI_CONFIG_DIR).toBe(dirs.config);
    expect(env.LARKSUITE_CLI_DATA_DIR).toBe(dirs.data);
    expect(env.LARKSUITE_CLI_NO_UPDATE_NOTIFIER).toBe("1");
    expect(env.LARKSUITE_CLI_NO_SKILLS_NOTIFIER).toBe("1");
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HTTPS_PROXY).toBe("http://127.0.0.1:8080");
    expect(JSON.stringify(env)).not.toContain(SECRET);
    expect(JSON.stringify(env)).not.toContain("u-secret-token");
    expect(JSON.stringify(env)).not.toContain("oc-secret");
    expect(JSON.stringify(env)).not.toContain("custom-secret");
    expect(dirs.root.startsWith(path.join(root, "feishu-office") + path.sep)).toBe(true);
    for (const d of [dirs.root, dirs.config, dirs.data, dirs.home]) {
      expect(fs.statSync(d).mode & 0o777).toBe(0o700);
    }
  });

  it("enforces native binary magic, direct binary resolution and >=1.0.101 <2.0.0 version gate", async () => {
    const probe = path.join(root, "magic-probe.bin");
    const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0, 0]);
    fs.writeFileSync(probe, elf);
    expect(await isNativeBinary(probe, "linux")).toBe(true);
    expect(await isNativeBinary(probe, "win32")).toBe(false);
    fs.writeFileSync(probe, Buffer.from([0x4d, 0x5a, 0x90, 0]));
    expect(await isNativeBinary(probe, "win32")).toBe(true);
    expect(await isNativeBinary(probe, "linux")).toBe(false);
    fs.writeFileSync(probe, Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
    expect(await isNativeBinary(probe, "darwin")).toBe(true);
    fs.writeFileSync(probe, "#!/bin/sh\necho hi\n");
    expect(await isNativeBinary(probe, "linux")).toBe(false);

    const layout = path.join(root, "npm-layout");
    const prefixBin = path.join(layout, "bin");
    const pkgDir = path.join(layout, "lib", "node_modules", "@larksuite", "cli");
    fs.mkdirSync(path.join(pkgDir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(pkgDir, "bin"), { recursive: true });
    fs.mkdirSync(prefixBin, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "scripts", "run.js"), "#!/usr/bin/env node\n");
    fs.writeFileSync(path.join(pkgDir, "bin", "lark-cli"), elf);
    fs.symlinkSync(path.join(pkgDir, "scripts", "run.js"), path.join(prefixBin, "lark-cli"));
    expect(await resolveFeishuBinary(prefixBin, "linux")).toBe(path.join(pkgDir, "bin", "lark-cli"));
    expect(await resolveFeishuBinary(`${path.join(layout, "..")}relative${path.delimiter}${prefixBin}`, "linux"))
      .toBe(path.join(pkgDir, "bin", "lark-cli"));
    await expect(resolveFeishuBinary(path.join(root, "empty-dir"), "linux")).rejects.toMatchObject({ code: "missing" });

    const scriptBin = path.join(root, "script-bin");
    fs.mkdirSync(scriptBin, { recursive: true });
    fs.writeFileSync(path.join(scriptBin, "lark-cli"), "#!/bin/sh\necho fake\n", { mode: 0o755 });
    await expect(resolveFeishuBinary(scriptBin, "linux")).rejects.toMatchObject({ code: "missing" });

    expect(isSupportedVersion("lark-cli version 1.0.100\n")).toBeUndefined();
    expect(isSupportedVersion("lark-cli version 1.0.101\n")).toBe("1.0.101");
    expect(isSupportedVersion("lark-cli version 1.9.9\n")).toBe("1.9.9");
    expect(isSupportedVersion("lark-cli version 2.0.0\n")).toBeUndefined();
    expect(isSupportedVersion("v1.0.101\n")).toBeUndefined();
  });

  it("accepts only official https OAuth verification URLs without userinfo or port", () => {
    expect(isOfficeVerificationUrl("https://open.feishu.cn/open-apis/authen/v1/authorize?x=1")).toBe(true);
    expect(isOfficeVerificationUrl("https://accounts.larksuite.com/authorize")).toBe(true);
    expect(isOfficeVerificationUrl("https://open.larkoffice.com/authorize")).toBe(true);
    expect(isOfficeVerificationUrl("http://open.feishu.cn/authorize")).toBe(false);
    expect(isOfficeVerificationUrl("https://open.feishu.cn:8443/authorize")).toBe(false);
    expect(isOfficeVerificationUrl("https://user:pw@open.feishu.cn/authorize")).toBe(false);
    expect(isOfficeVerificationUrl("https://open.feishu.cn.evil.example/authorize")).toBe(false);
    expect(isOfficeVerificationUrl("https://evil.example/?redirect=https://open.feishu.cn")).toBe(false);
    expect(isOfficeVerificationUrl("javascript:alert(1)")).toBe(false);
    expect(isOfficeVerificationUrl(123)).toBe(false);
  });
});

describePosix("mapOfficeError matrix", () => {
  const fromStderr = (error: Record<string, unknown>, writing = false, extraInfo: Record<string, unknown> = {}) =>
    mapOfficeError(JSON.stringify({ ok: false, error }), "", { code: 3, ...extraInfo }, { writing, aborted: false });

  it("maps structured error types without leaking stderr or secret hints", () => {
    expect(fromStderr({ type: "validation", subtype: "bad_flag", message: SECRET }).code).toBe("invalid");
    expect(fromStderr({ type: "confirmation" }).code).toBe("invalid");

    expect(fromStderr({ type: "authentication", subtype: "token_expired", hint: SECRET }).code).toBe("unauthorized");
    expect(fromStderr({ type: "authentication", subtype: "refresh_server_error" }, true).code).toBe("unknown");
    expect(fromStderr({ type: "authentication", subtype: "refresh_server_error" }, false).code).toBe("unavailable");

    expect(fromStderr({ type: "config", subtype: "not_configured" }).code).toBe("unconfigured");
    expect(fromStderr({ type: "config", subtype: "bad_profile" }).code).toBe("unauthorized");

    for (const subtype of ["missing_scope", "token_scope_insufficient", "app_scope_not_applied"]) {
      const err = fromStderr({ type: "authorization", subtype, missing_scopes: ["base:record:read", "im:message", "docx:document:write_only"] });
      expect(err.code).toBe("denied");
      expect(err.detail).toBe("scope");
      expect(err.missingScopes).toEqual(["base:record:read", "im:message", "docx:document:write_only"]);
    }
    const noScopeList = fromStderr({ type: "authorization", subtype: "missing_scope", missing_scopes: ["im:message"] });
    expect(noScopeList.missingScopes).toEqual(["im:message"]);
    expect(fromStderr({ type: "authorization", subtype: "user_unauthorized" }).code).toBe("unauthorized");
    for (const subtype of ["app_disabled", "app_unavailable"]) {
      const err = fromStderr({ type: "authorization", subtype });
      expect([err.code, err.detail]).toEqual(["denied", "app"]);
    }
    for (const subtype of ["permission_denied", "not_resource_owner", undefined]) {
      const err = fromStderr({ type: "authorization", ...(subtype ? { subtype } : {}), message: SECRET });
      expect([err.code, err.detail]).toEqual(["denied", "resource"]);
      expect(err.message).toBe("denied");
    }

    expect(fromStderr({ type: "api", subtype: "conflict" }, true).code).toBe("conflict");
    for (const subtype of ["invalid_parameters", "not_found", "already_exists", "feature_not_available", "ownership_mismatch", "failed_precondition"]) {
      expect(fromStderr({ type: "api", subtype }, true).code).toBe("invalid");
    }
    expect(fromStderr({ type: "api", subtype: "quota_exceeded" }, true).code).toBe("unknown");
    expect(fromStderr({ type: "api", subtype: "quota_exceeded" }, false).code).toBe("unavailable");
    for (const subtype of ["cross_tenant", "cross_brand"]) {
      const err = fromStderr({ type: "api", subtype });
      expect([err.code, err.detail]).toEqual(["denied", "resource"]);
    }
    for (const [type, subtype] of [["api", "internal_error"], ["api", "timeout"], ["network", "timeout"], ["network", "dns"], ["internal", "panic"], ["weird", "x"]]) {
      const w = fromStderr({ type, subtype }, true);
      const r = fromStderr({ type, subtype }, false);
      expect(w.code).toBe("unknown");
      expect(r.code).toBe("unavailable");
      if (subtype === "timeout") expect(w.detail).toBe("timeout");
    }
    expect(fromStderr({ type: "api", subtype: "internal_error" }, true, { timedOut: true }).detail).toBe("timeout");

    const policyWrite = fromStderr({ type: "policy", subtype: "content_safety" }, true);
    expect([policyWrite.code, policyWrite.detail]).toEqual(["unknown", "policy"]);
    const policyRead = fromStderr({ type: "policy", subtype: "content_safety" }, false);
    expect([policyRead.code, policyRead.detail]).toEqual(["denied", "policy"]);
    const policyAccess = fromStderr({ type: "policy", subtype: "access_denied" }, true);
    expect([policyAccess.code, policyAccess.detail]).toEqual(["denied", "policy"]);
  });

  it("falls back to partial/exit-code/transient rules and honors outer abort", () => {
    const partial = mapOfficeError("", '{"ok":false,"error":{"type":"api","subtype":"x"}}'.replace('{"ok":false,"error":{"type":"api","subtype":"x"}}', '{"ok":false,"code":999,"msg":"' + SECRET + '"}'), { code: 1 }, { writing: true, aborted: false });
    expect([partial.code, partial.detail, partial.message]).toEqual(["unknown", "partial", "unknown"]);
    expect(mapOfficeError("", '{"ok":true,"data":{"result":"failed"}}', { code: 1 }, { writing: true, aborted: false }).code).toBe("unknown");
    expect(mapOfficeError("", '{"ok":false}', { code: 1 }, { writing: false, aborted: false }).code).toBe("unavailable");
    expect(mapOfficeError("", "not json", { code: 2 }, { writing: false, aborted: false }).code).toBe("invalid");
    expect(mapOfficeError("", "not json", { code: 2 }, { writing: true, aborted: false }).code).toBe("unknown");
    expect(mapOfficeError("raw stderr " + SECRET, "raw out", { code: 1, timedOut: true }, { writing: true, aborted: false }))
      .toMatchObject({ code: "unknown", detail: "timeout", message: "unknown" });
    expect(mapOfficeError("", "", { code: null }, { writing: true, aborted: true }).code).toBe("cancelled");
  });
});

describePosix("localOfficeCli against native fake lark-cli", () => {
  beforeAll(() => {
    vi.stubEnv("LARKSUITE_APP_SECRET", "env-should-be-stripped-" + SECRET);
    vi.stubEnv("OPENCLAW_TOKEN", "openclaw-secret-marker");
    vi.stubEnv("CUSTOM_SECRET_MARKER", "custom-env-secret");
  });
  afterAll(() => {
    delete process.env.LARKSUITE_APP_SECRET;
    delete process.env.OPENCLAW_TOKEN;
    delete process.env.CUSTOM_SECRET_MARKER;
  });

  it("configures isolated profile with secret on stdin only, caches by secretHash, re-inits on change and cleans failed init", async () => {
    resetCtl();
    clearCalls();
    botSettings.set("g1", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    const dirs = officeDirs("g1");
    fs.rmSync(dirs.root, { recursive: true, force: true });

    const cli = await localOfficeCli("g1", new AbortController().signal);
    expect(cli.version).toBe("1.0.101");
    expect(cli.current?.()).toBe(true);

    const log1 = calls();
    const initCalls = log1.filter(c => c.argv.includes("init"));
    expect(initCalls).toHaveLength(1);
    const initArgv = initCalls[0]!.argv.join(" ");
    expect(initArgv).toContain("--app-secret-stdin");
    expect(initArgv).toContain("--app-id=" + APP_ID);
    expect(initArgv).not.toContain(SECRET);
    expect(initCalls[0]!.stdin).toBe(SECRET + "\n");
    expect(initCalls[0]!.leak).toBe(0);
    expect(log1.filter(c => c.argv.join(" ").includes("config strict-mode user") || c.argv.join(" ").includes("strict-mode user"))).toHaveLength(1);
    expect(log1.every(c => c.leak === 0)).toBe(true);

    const metaPath = path.join(dirs.config, "mira-office.meta.json");
    const metaRaw = fs.readFileSync(metaPath, "utf8");
    expect(JSON.parse(metaRaw)).toEqual({ secretHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(metaRaw).not.toContain(SECRET);
    expect(fs.statSync(metaPath).mode & 0o777).toBe(0o600);

    // Second open with same secret skips config init.
    clearCalls();
    const cli2 = await localOfficeCli("g1", new AbortController().signal);
    expect(calls().some(c => c.argv[1] === "init")).toBe(false);
    expect(cli2.current?.()).toBe(true);

    // Secret rotation invalidates current() and re-runs config init on next open.
    botSettings.set("g1", { appId: APP_ID, appSecret: "rotated-secret-123", domain: "feishu", enabled: true });
    expect(cli.current?.()).toBe(false);
    await expect(cli.call("base.table-list", { baseToken: "bascn123456", offset: 0, limit: 50 }, new AbortController().signal))
      .rejects.toMatchObject({ code: "unauthorized" });
    clearCalls();
    await localOfficeCli("g1", new AbortController().signal);
    expect(calls().filter(c => c.argv[1] === "config" && c.argv[2] === "init")).toHaveLength(1);

    // Failed config init removes partial local profile and meta file.
    botSettings.set("g1", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    resetCtl();
    setCtl("init.fail", "1");
    clearCalls();
    const err = await problemOf(() => localOfficeCli("g1", new AbortController().signal));
    expect(err.code).toBe("unavailable");
    const logFail = calls();
    expect(logFail.some(c => c.argv[1] === "config" && c.argv[2] === "remove")).toBe(true);
    expect(fs.existsSync(path.join(dirs.config, "config.json"))).toBe(false);
    expect(fs.existsSync(metaPath)).toBe(false);

    botSettings.set("g1", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    // Disabled bot credential gate.
    botSettings.set("disabled-bot", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: false });
    await expect(localOfficeCli("disabled-bot", new AbortController().signal)).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("rejects unsupported CLI versions before touching config", async () => {
    resetCtl();
    setCtl("version.out", "lark-cli version 1.0.100\n");
    await expect(localOfficeCli("g2", new AbortController().signal)).rejects.toMatchObject({ code: "version" });
    setCtl("version.out", "lark-cli version 2.0.0\n");
    await expect(localOfficeCli("g2", new AbortController().signal)).rejects.toMatchObject({ code: "version" });
  });

  it("maps verify() outcomes and call() envelopes/errors/timeout/abort precisely", async () => {
    resetCtl();
    botSettings.set("g3", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    const cli = await localOfficeCli("g3", new AbortController().signal);
    const signal = new AbortController().signal;

    const who = await cli.verify(signal);
    expect(who).toEqual({ appId: APP_ID, openId: OPEN_ID, domain: "feishu", scopes: expect.any(Set) });
    expect(who.scopes.size).toBe(6);

    // u.error object maps through mapOfficeError
    setCtl("auth-status.out", JSON.stringify({
      appId: APP_ID,
      identities: { user: { status: "unauthorized", available: false, verified: false, error: { type: "authorization", subtype: "user_unauthorized" } } },
    }));
    await expect(cli.verify(signal)).rejects.toMatchObject({ code: "unauthorized" });
    setCtl("auth-status.out", JSON.stringify({
      appId: APP_ID,
      identities: { user: { status: "verify_failed", available: false, verified: false } },
    }));
    await expect(cli.verify(signal)).rejects.toMatchObject({ code: "unavailable" });
    setCtl("auth-status.out", JSON.stringify({
      appId: APP_ID,
      identities: { user: { status: "not_configured", available: false, verified: false } },
    }));
    await expect(cli.verify(signal)).rejects.toMatchObject({ code: "unconfigured" });
    setCtl("auth-status.out", JSON.stringify({ appId: "cli_ffffffffffffffff", identities: {} }));
    await expect(cli.verify(signal)).rejects.toMatchObject({ code: "mismatch" });
    resetCtl();

    // call() returns envelope.data and passes doc content via stdin only.
    clearCalls();
    const content = "# 新段落内容 " + crypto.randomUUID();
    setCtl("docs-+update.out", JSON.stringify({ ok: true, data: { result: "success", document: { revision_id: 12 } } }));
    const res = await cli.call("docs.update", {
      docToken: "doxcn123456", command: "append", revisionId: 11, content,
    }, signal);
    expect(res).toEqual({ result: "success", document: { revision_id: 12 } });
    const docCall = calls().find(c => c.argv.includes("+update"))!;
    expect(docCall.argv).toContain("--content=-");
    expect(docCall.stdin).toBe(content);
    expect(docCall.argv.join(" ")).not.toContain("新段落内容");
    expect(docCall.argv.join(" ")).not.toContain(SECRET);
    expect(docCall.leak).toBe(0);

    // Non-envelope stdout on read -> unavailable, on write -> unknown/partial.
    setCtl("base-+table-list.out", '{"tables":[]}');
    await expect(cli.call("base.table-list", {}, signal)).rejects.toMatchObject({ code: "unavailable" });
    setCtl("base-+record-batch-update.out", '{"ok":true,"data":{"result":"partial_success"}}');
    await expect(cli.call("base.record-update", {}, signal)).rejects.toMatchObject({ code: "unknown", detail: "partial" });

    // Timed-out write maps to unknown + timeout detail (never blind-retryable error code "invalid").
    resetCtl();
    setCtl("base-+record-batch-update.err", JSON.stringify({ ok: false, error: { type: "api", subtype: "timeout" } }));
    setCtl("base-+record-batch-update.code", "3");
    await expect(cli.call("base.record-update", {}, signal)).rejects.toMatchObject({ code: "unknown", detail: "timeout" });
    setCtl("base-+table-list.err", JSON.stringify({ ok: false, error: { type: "network", subtype: "timeout" } }));
    setCtl("base-+table-list.code", "3");
    await expect(cli.call("base.table-list", {}, signal)).rejects.toMatchObject({ code: "unavailable", detail: "timeout" });
    resetCtl();

    // Slow child killed by caller abort -> cancelled.
    setCtl("sleep.ms", "5000");
    const ac = new AbortController();
    const pendingCall = cli.call("docs.fetch", { docToken: "doxcn123456", detail: "simple" }, ac.signal);
    setTimeout(() => ac.abort(), 100);
    await expect(pendingCall).rejects.toMatchObject({ code: "cancelled" });
    delCtl("sleep.ms");

    // Missing executable after resolution -> missing.
    botSettings.set("g4", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    const soloBinDir = path.join(root, "solo-bin");
    fs.mkdirSync(soloBinDir, { recursive: true });
    fs.copyFileSync(fakeBin, path.join(soloBinDir, "lark-cli"));
    fs.chmodSync(path.join(soloBinDir, "lark-cli"), 0o755);
    vi.stubEnv("PATH", soloBinDir);
    const soloCli = await localOfficeCli("g4", signal);
    fs.rmSync(path.join(soloBinDir, "lark-cli"));
    await expect(soloCli.call("base.table-list", {}, signal)).rejects.toMatchObject({ code: "missing" });
    vi.stubEnv("PATH", binDir);
  });

  it("startDeviceLogin keeps deviceCode host-only, handles partial scope and denial, and revokeOfficeProfile cleans only its own grant dir", async () => {
    resetCtl();
    clearCalls();
    botSettings.set("g5", { appId: APP_ID, appSecret: SECRET, domain: "feishu", enabled: true });
    botSettings.set("g6", { appId: "cli_cccccccccccccccc", appSecret: "other-secret-123", domain: "feishu", enabled: true });
    const signal = new AbortController().signal;

    const handle = await startDeviceLogin("g5", signal);
    expect(handle.verificationUrl).toContain("https://open.feishu.cn/");
    expect(handle.expiresIn).toBe(240);
    expect((handle as Record<string, unknown>).deviceCode).toBeUndefined();
    expect(JSON.stringify(handle)).not.toContain("dc_host_secret_99");

    const loginCalls = calls().filter(c => c.argv[1] === "auth" && c.argv[2] === "login");
    expect(loginCalls).toHaveLength(1);
    expect(loginCalls[0]!.argv).toContain("--scope=" + OFFICE_SCOPES.join(" "));
    expect(loginCalls[0]!.argv).toContain("--no-wait");
    expect(loginCalls[0]!.argv.join(" ")).not.toContain("dc_host_secret_99");

    clearCalls();
    await handle.complete(signal);
    const completeCall = calls().find(c => c.argv.includes("--device-code=dc_host_secret_99"));
    expect(completeCall).toBeDefined();
    expect(completeCall!.leak).toBe(0);

    // Partial-scope exit 3 with authorization_complete still succeeds.
    setCtl("auth-login.out", JSON.stringify({ event: "authorization_complete", user_open_id: OPEN_ID }));
    setCtl("auth-login.code", "3");
    await expect(handle.complete(signal)).resolves.toBeUndefined();

    // access_denied -> denied/policy.
    setCtl("auth-login.out", "{}");
    setCtl("auth-login.err", JSON.stringify({ ok: false, error: { type: "authorization", subtype: "access_denied" } }));
    await expect(handle.complete(signal)).rejects.toMatchObject({ code: "denied", detail: "policy" });
    resetCtl();

    // Non-official verification URL rejected.
    setCtl("auth-login.out", JSON.stringify({ verification_url: "https://evil.example/auth", device_code: "dc_x", expires_in: 120 }));
    await expect(startDeviceLogin("g5", signal)).rejects.toMatchObject({ code: "unavailable" });
    resetCtl();

    // Prepare isolated dirs for g5 and sibling g6, revoke g5 and verify only g5's dir is removed.
    const cli5 = await localOfficeCli("g5", signal);
    await cli5.verify(signal);
    await localOfficeCli("g6", signal);
    const d5 = officeDirs("g5"), d6 = officeDirs("g6");
    fs.writeFileSync(path.join(d5.data, "token-store.bin"), "encrypted-token");
    fs.writeFileSync(path.join(d6.data, "token-store.bin"), "keep-me");
    clearCalls();
    await revokeOfficeProfile("g5");
    expect(fs.existsSync(d5.root)).toBe(false);
    expect(fs.existsSync(d6.root)).toBe(true);
    expect(fs.existsSync(path.join(d6.data, "token-store.bin"))).toBe(true);
    expect(fs.existsSync(path.join(d6.config, "config.json"))).toBe(true);
    const revokeLog = calls().map(c => c.argv.slice(1).join(" "));
    expect(revokeLog).toContain("auth logout --json --profile=mira-office");
    expect(revokeLog).toContain("config remove --profile=mira-office");

    // Even when binary is absent from PATH, local dirs are still removed.
    vi.stubEnv("PATH", path.join(root, "no-such-bin"));
    await revokeOfficeProfile("g6");
    vi.stubEnv("PATH", binDir);
    expect(fs.existsSync(d6.root)).toBe(false);
  });
});
