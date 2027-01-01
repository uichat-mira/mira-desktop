import { execFile } from "node:child_process";
import { wecomRobotSettings } from "../wecom/smart-robot";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { access, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

export type Problem = "missing" | "version" | "unauthorized" | "mismatch" | "unavailable" | "denied" | "invalid" | "unknown";
export class OfficeError extends Error {
  constructor(readonly code: Problem) { super(code); }
}
export type Principal = { bot: string; owner: string };
export type Method = "contact.users.search" | "calendar.schedules.list" | "calendar.schedules.free.list"
  | "calendar.schedules.get" | "calendar.schedules.create";
export type Data = Record<string, unknown>;
export interface OfficeCli {
  version: string;
  current?(): boolean;
  methods(signal: AbortSignal): Promise<Set<string>>;
  verify(signal: AbortSignal): Promise<Principal>;
  call(method: Method, data: Data, signal: AbortSignal): Promise<Data>;
}

// Resolve the native executable from the official npm installation. Invoking
// the JS/cmd launcher would leave a grandchild running on abort or timeout.
async function binary() {
  const name = process.platform === "win32" ? "wecom-cli.exe" : "wecom-cli";
  const platform = "@wecom/cli-" + process.platform + "-" + process.arch;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    try {
      const file = await realpath(path.join(dir, name));
      if (path.basename(file) === name) return file;
      const manifest = createRequire(file).resolve(platform + "/package.json");
      const target = path.join(path.dirname(manifest), "bin", name);
      await access(target);
      return target;
    } catch {
      // On Windows, npm puts .cmd shims and node_modules side by side.
      if (process.platform !== "win32") continue;
      try {
        const entry = path.join(dir, "node_modules/@wecom/cli/bin/wecom.js");
        await access(entry);
        const manifest = createRequire(entry).resolve(platform + "/package.json");
        const target = path.join(path.dirname(manifest), "bin", name);
        await access(target);
        return target;
      } catch { continue; }
    }
  }
  throw new OfficeError("missing");
}

function decode(raw: string): Data {
  let value;
  try { value = JSON.parse(raw); } catch { throw new OfficeError("unavailable"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OfficeError("unavailable");
  if (value.error || Number(value.errcode ?? 0) !== 0) throw new OfficeError("denied");
  return value;
}

// whoami describes the robot and the human who authorized Office. A message
// sender's from.userid is a different field, potentially in a different ID space.
function identity(data: Data): Principal | undefined {
  const context = data.extra_identity_context;
  if (typeof context !== "string") return;
  const ids = Array.from(context.matchAll(/^ID[：:]\s*([^\s]+)\s*$/gmu), m => m[1]);
  if (ids.length === 2) return {bot:ids[0],owner:ids[1]};
}
export function matchesIdentity(data: Data, who: Principal) {
  const actual = identity(data);
  return actual?.bot === who.bot && actual.owner === who.owner;
}

// The official manual flow reads from a terminal. Never put the robot secret
// in argv, environment, progress events, error text or the user's CLI profile.
async function initialize(executable:string, env:NodeJS.ProcessEnv, cwd:string,
  bot:string, secret:string, signal:AbortSignal) {
  const {default:pty} = await import("node-pty");
  signal.throwIfAborted();
  if (/[\x00-\x1f\x7f]/.test(bot + secret)) throw new OfficeError("unauthorized");
  await new Promise<void>((resolve,reject)=>{
    const terminal = pty.spawn(executable,["auth","init","--manual"],{cwd,env,cols:130,rows:36});
    const abort = () => terminal.kill(process.platform==="win32" ? undefined : "SIGKILL");
    const timer = setTimeout(abort,12_000);
    signal.addEventListener("abort",abort,{once:true});
    let step = 0;
    let prompt = "";
    terminal.onData(chunk=>{
      if (step >= 2 || signal.aborted) return;
      prompt = (prompt+chunk).slice(-1024).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,"");
      if (!(step === 0 ? /Bot ID/i : /Secret/i).test(prompt)) return;
      prompt = "";
      terminal.write((step++ === 0 ? bot : secret)+"\r");
    });
    terminal.onExit(({exitCode})=>{
      clearTimeout(timer);
      signal.removeEventListener("abort",abort);
      if (step === 2 && exitCode === 0 && !signal.aborted) resolve();
      else reject(new OfficeError("unauthorized"));
    });
  });
}

export async function localOfficeCli(robot:string, signal: AbortSignal): Promise<OfficeCli> {
  const config = wecomRobotSettings(robot);
  if (!config.enabled || !config.botId || !config.secret) throw new OfficeError("unauthorized");
  const executable = await binary();
  signal.throwIfAborted();
  const directory = mkdtempSync(path.join(os.tmpdir(),"mira-wecom-"));
  const dispose = () => {
    try { rmSync(directory,{force:true,recursive:true,maxRetries:2}); }
    catch { console.warn("WeCom CLI temporary directory cleanup failed"); }
  };
  signal.addEventListener("abort",dispose,{once:true});
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SystemRoot","TEMP","TMP","TMPDIR",
    "LANG","LC_ALL","HTTPS_PROXY","HTTP_PROXY","NO_PROXY","https_proxy","http_proxy","no_proxy"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.WECOM_CLI_CONFIG_DIR = directory;
  env.WECOM_CLI_LOG_DIR = path.join(directory,"logs");
  env.WECOM_CLI_TMP_DIR = path.join(directory,"tmp");
  function configured() {
    try {
      const now = wecomRobotSettings(robot);
      return now.enabled && now.botId === config.botId && now.secret === config.secret;
    } catch { return false; }
  }
  const stamp = () => {
    try {
      const s = statSync(path.join(env.WECOM_CLI_CONFIG_DIR!, "credentials.enc"), {bigint:true});
      return [s.dev,s.ino,s.ctimeNs].join("/");
    } catch { return undefined; }
  };
  let verified:string|undefined;
  let principal:Principal|undefined;
  const current = () => !!verified && verified === stamp() && configured();
  function run(args: string[], abort: AbortSignal, writing = false) {
    abort.throwIfAborted();
    return new Promise<string>((resolve, reject) => {
      execFile(executable, args, {env, cwd: directory, windowsHide:true, signal:abort,
        timeout: 12_000, killSignal:"SIGKILL", maxBuffer: 2 * 1024 * 1024, encoding:"utf8"},
      (err, out, stderr) => {
        if (!err) return resolve(out.trim());
        // Never propagate execFile's error (it contains argv and stderr).
        if (err.code === "ENOENT") return reject(new OfficeError("missing"));
        // Only a structured negative receipt can clear a write claim.
        let code:number|undefined;
        for (const output of [stderr,out]) {
          try { code = Number(JSON.parse(output).errcode); if (code) break; } catch { /* No structured receipt. */ }
        }
        const denied = code === 850002 || code === 853004;
        reject(new OfficeError(denied ? "denied" : writing ? "unknown" : "unavailable"));
      });
    });
  }
  const version = /^wecom-cli (\d+\.\d+\.\d+)/.exec(await run(["--version"],signal))?.[1];
  if (!version || !/^1\./.test(version) || Number(version.split(".")[1]) < 2 || version === "1.2.0")
    throw new OfficeError("version");
  await initialize(executable,env,directory,config.botId,config.secret,signal);
  return {
    version, current,
    async verify(abort) {
      if (!configured()) throw new OfficeError("unauthorized");
      const status = await run(["auth","show"],abort);
      if (!/^Status:\s*authorized\s*$/m.test(status)) throw new OfficeError("unauthorized");
      if (/^Bot ID:\s*(\S+)/m.exec(status)?.[1] !== config.botId) throw new OfficeError("mismatch");
      const actual = identity(decode(await run(["identity","whoami"],abort)));
      if (!actual || actual.bot !== config.botId || (principal && actual.owner !== principal.owner))
        throw new OfficeError("mismatch");
      verified = stamp();
      if (!verified || !configured()) throw new OfficeError("unauthorized");
      principal = actual;
      return actual;
    },
    async methods(abort) {
      const list = JSON.parse(await run(["schema","list"],abort)) as {methods:{name:string}[]}[];
      return new Set(list.flatMap(s => s.methods.map(m => m.name)));
    },
    async call(method, data, abort) {
      if (!principal || !current()) throw new OfficeError("mismatch");
      const writing = method === "calendar.schedules.create";
      const raw = await run([...method.split("."),"--json",JSON.stringify(data)],abort,writing);
      try {
        const result = decode(raw);
        if (result.extra_identity_context && !matchesIdentity(result,principal))
          throw new OfficeError("mismatch");
        if (writing && !result.schedule_id) throw new OfficeError("unknown");
        return result;
      } catch (error) {
        if (writing && !(error instanceof OfficeError && error.code === "denied")) throw new OfficeError("unknown");
        throw error;
      }
    },
  };
}
