import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { randomUUID, randomInt } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const args = new Set(process.argv.slice(2));
const ciIfSupported = args.has("--ci-if-supported");
const interactOnly = args.has("--interact-only");
const durableOnly = args.has("--durable-only");
const durableVisionOnly = args.has("--durable-vision-only");
const profileLoginOnly = args.has("--profile-login-only");
const nativeObserveOnly = args.has("--native-observe-only");
const nativeInteractOnly = args.has("--native-interact-only");
const harnessObserveOnly = args.has("--harness-observe-only");
const supportedCiRuntime = process.env.CI === "true" && process.platform === "win32";

if (ciIfSupported && !supportedCiRuntime) {
  process.stdout.write(
    "Browser Host Electron smoke skipped outside Windows CI; run pnpm smoke:browser-host:electron explicitly for a local native smoke.\n",
  );
  process.exit(0);
}

const require = createRequire(import.meta.url);
const electronExecutable = require("electron");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const artifactRoot = path.join(root, ".test-artifact");
await mkdir(artifactRoot, { recursive: true });
const userData = await mkdtemp(path.join(artifactRoot, "browser-profile-smoke-"));
const fixtureSession = randomUUID();
const marker=durableVisionOnly?String(randomInt(100000,1000000)):"DURABLE-"+randomUUID().slice(0,12);
const server = createServer((req, res) => {
  if (req.url === "/session-start") {
    res.writeHead(303, {"Set-Cookie":"mira_fixture_session="+fixtureSession+"; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax",Location:"/session-check","Cache-Control":"no-store"});
    res.end(); return;
  }
  if (req.url === "/session-check") {
    const authenticated=(req.headers.cookie??"").split(";").some(v=>v.trim()==="mira_fixture_session="+fixtureSession);
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"});
    res.end(authenticated ? "<title>Test account</title><h1>Authenticated test session</h1>" : '<title>Test account</title><h1>Not authenticated</h1><a href="/session-start">Start disposable test session</a>');
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html", "Cache-Control": "no-store" });
  if (durableVisionOnly) {
    // The receipt exists only in rendered pixels, not DOM text or metadata.
    res.end(`<!doctype html><title>Visual fixture</title><body style="margin:0;background:white"><canvas width="520" height="240"></canvas><script>const c=document.querySelector("canvas").getContext("2d");c.fillStyle="white";c.fillRect(0,0,520,240);c.fillStyle="black";c.font="bold 90px Arial";c.fillText(${JSON.stringify(marker)},30,145);</script></body>`);
    return;
  }
  if (req.url === "/interact-next") {
    // Keep the new document genuinely in flight when the next snapshot is requested.
    setTimeout(() => res.end("<!doctype html><title>Interact destination</title><h1>Navigation complete</h1>"), 250);
    return;
  }
  res.end(`<!doctype html><title>Profile fixture</title>
    <body style="background:#c02040;color:white;min-height:2400px">
    <h1>Native observation fixture</h1><label for="query">Query fixture</label><input id="query"><label for="limited">Limited fixture</label><input id="limited" maxlength="3">
    <button id="continue">Continue</button><p id="result">Pending</p><a href="/interact-next">Next fixture</a><a href="/interact-next" target="_blank" rel="noopener">Popup fixture</a><form action="/interact-next" method="post" target="_blank"><input type="hidden" name="secret" value="popup-post-private"><button>Post popup fixture</button></form>
    <script>
      const input=document.querySelector("#query"), result=document.querySelector("#result");
      input.addEventListener("input",()=>{result.textContent="Entered: "+input.value});
      document.querySelector("#continue").addEventListener("click",()=>{
        result.textContent="Applied: "+input.value;
        const old=document.querySelector("#continue");old.replaceWith(old.cloneNode(true));
      });
      window.addEventListener("scroll",()=>{document.querySelector("h1").textContent="Native observation fixture; scrolled "+Math.round(window.scrollY)});
    </script></body>`);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const url = `http://127.0.0.1:${server.address().port}/profile`;

function run(file, phase = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(electronExecutable, [path.join(root, "electron", file)], {
      cwd: root,
      env: { ...process.env, ELECTRON_ENABLE_LOGGING: "1", MIRA_BROWSER_SMOKE_USER_DATA: userData, MIRA_BROWSER_SMOKE_URL: url, MIRA_BROWSER_SMOKE_PHASE: phase, MIRA_BROWSER_SMOKE_NODE_PATH: process.execPath, MIRA_BROWSER_SMOKE_MARKER: marker },
      stdio: "inherit",
    });
    const timeout = setTimeout(() => child.kill(), durableOnly || durableVisionOnly ? 240_000 : 30_000);
    child.once("error", (error) => { clearTimeout(timeout); reject(error); });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      if (code !== 0 || signal) reject(new Error(`${file} ${phase} exited: ${code ?? signal}`));
      else resolve();
    });
  });
}

try {
  if(nativeInteractOnly){await run("browser-native-action.smoke.cjs");}
  else if(nativeObserveOnly){await run("browser-native-observe.smoke.cjs");}
  else if(harnessObserveOnly){await run("browser-observation.smoke.cjs");}
  else if(durableVisionOnly){await run("browser-observation.smoke.cjs","durable-vision");}
  else if(durableOnly){await run("browser-observation.smoke.cjs","durable");}
  else {
  if (!interactOnly && !profileLoginOnly) {
    await run("browser-native-observe.smoke.cjs");
    await run("browser-native-action.smoke.cjs");
    await run("browser-host.smoke.cjs");
    await run("browser-observation.smoke.cjs");
    await run("browser-profile.smoke.cjs", "seed");
    await run("browser-profile.smoke.cjs", "verify");
  }
  if (!profileLoginOnly) await run("browser-observation.smoke.cjs", "interact");
  if (!interactOnly) {
    await run("browser-session-login.smoke.cjs","login-seed");
    await run("browser-session-login.smoke.cjs","login-verify");
  }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
  await rm(userData, { recursive: true, force: true, maxRetries: 3 });
}
