const assert = require("node:assert/strict");
const test = require("node:test");
const { attachUserTerminal } = require("./user-terminal.cjs");

function fixture() {
  const frame = {url:"app"};
  const win = {isDestroyed:()=>false,webContents:{mainFrame:frame}};
  const event = {sender:win.webContents,senderFrame:frame};
  let open, control, calls=0;
  const release = attachUserTerminal({
    ipcMain:{handle:(_,fn)=>{open=fn;},on:(_,fn)=>{control=fn;}},
    getMainWindow:()=>win, getBackendUrl:()=>"http://local",
    isAppFrame:url=>url==="app",
    net:{fetch:async()=>{calls++;return {ok:false};}},
  });
  const id = crypto.randomUUID();
  return {event,control,release,calls:()=>calls,open:()=>open(event,id,"thread","x".repeat(32),{cols:80,rows:24})};
}
test("foreign frames cannot request workspace resolution",async()=>{
  const f = fixture();
  f.event.senderFrame.url = "foreign";
  await assert.rejects(f.open(), /Invalid terminal/);
  f.event.senderFrame = {url:"app"};
  await assert.rejects(f.open(), /Invalid terminal/);
  assert.equal(f.calls(),0);
});
test("denied local workspace never starts a shell or leaves a session reserved",async()=>{
  const f = fixture();
  await assert.rejects(f.open(), /Workspace unavailable/);
  await assert.rejects(f.open(), /Workspace unavailable/);
  assert.equal(f.calls(),2);
  f.release();
});

test("Mira zsh keeps user startup files and shortens the prompt without color blocks", {
  skip: process.platform !== "darwin",
}, t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const { execFileSync } = require("node:child_process");
  const { stripVTControlCharacters } = require("node:util");
  const artifacts = path.resolve(__dirname, "../.test-artifact");
  fs.mkdirSync(artifacts, {recursive: true});
  const home = fs.mkdtempSync(path.join(artifacts, "prompt-"));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  fs.writeFileSync(path.join(home, ".zshenv"), "export MIRA_ENV_LOADED=yes\n");
  fs.writeFileSync(path.join(home, ".zshrc"), "alias sample=true\nPROMPT='%K{blue}old%k'\nsetopt promptsubst\n");
  fs.mkdirSync(path.join(home, "folder"));
  execFileSync("git", ["init", "-q", "-b", "feature/long-%F{blue}-name"], {cwd: home});
  const output = execFileSync("/bin/zsh", ["-ilc", [
    '[[ $ZDOTDIR == "$HOME" && $MIRA_ENV_LOADED == yes ]] && alias sample >/dev/null || exit 1',
    'COLUMNS=80; _mira_prompt; print -P "$PROMPT"',
    'cd folder; _mira_prompt; print -P "$PROMPT"',
    'COLUMNS=23; _mira_prompt; print -P "$PROMPT"',
  ].join("\n")], {cwd:home,encoding:"utf8",env:{
    PATH:process.env.PATH, TERM:"xterm-256color", HOME:home,
    ZDOTDIR:path.join(__dirname,"terminal-zsh"), MIRA_ORIGINAL_ZDOTDIR:home,
  }});
  assert.doesNotMatch(output, /\x1b\[4[0-7]m/);
  const lines = stripVTControlCharacters(output).trimEnd().split("\n");
  assert.equal(lines[0],"workspace  feature/long-%F{blue}-name");
  assert.equal(lines[2],"workspace/folder  feature/long-%F{blue}-name");
  assert.ok(lines[4].length <= 23);
  assert.equal(lines[5],"❯");
});

test("PowerShell uses a static post-profile prompt and keeps workspace data out of the command", () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const path = require("node:path");
  const root = "C:\\Mira 中文\\O'Brien $(sample)";
  let launch;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"user-terminal-worker.cjs"),"utf8"), {
    process: {platform:"win32", env:{}, argv:["node","-",root,"43","20"], on(){}},
    require(id) {
      assert.equal(id, "node-pty");
      return {spawn(shell, args, options) {
        launch = {shell, args, options};
        return {onData(){},onExit(){}};
      }};
    },
  });
  const {shell,args,options} = launch;
  assert.equal(shell,"powershell.exe");
  assert.deepEqual([...args.slice(0,3)],["-NoLogo","-NoExit","-Command"]);
  assert.equal(options.cwd,root);
  assert.equal(options.env.MIRA_TERMINAL_ROOT,root);
  assert.ok(!args[3].includes(root));
  assert.match(args[3],/function global:prompt/);
  assert.doesNotMatch(args[3],/\$PROFILE|Invoke-Expression/i);
});
