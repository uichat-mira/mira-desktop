// Evaluated by the same standalone Node executable as the backend, in its
// module directory. No renderer-supplied script, shell, flags or environment.
const pty = require("node-pty");
const windows = process.platform === "win32";
const shell = windows ? "powershell.exe" : process.env.SHELL || "/bin/sh";
const env = { ...process.env, TERM: "xterm-256color" };
if (process.platform === "darwin" && require("node:path").basename(shell) === "zsh") {
  if (env.ZDOTDIR !== undefined) env.MIRA_ORIGINAL_ZDOTDIR = env.ZDOTDIR;
  // Both source and packaged layouts start this worker in the server directory.
  env.ZDOTDIR = require("node:path").resolve("../electron/terminal-zsh");
}
// A fixed startup command runs after the user's PowerShell profile. Never
// interpolate a workspace or a branch name into the command.
const windowsPrompt = String.raw`
$global:MiraWorkspace = $env:MIRA_TERMINAL_ROOT.TrimEnd('\')
Remove-Item Env:MIRA_TERMINAL_ROOT
if (Get-Module PSReadLine) { Set-PSReadLineOption -ExtraPromptLineCount 1 }

function global:prompt {
  $previousExit = $global:LASTEXITCODE
  $esc = [char]27
  $place = $PWD.Path
  $root = $global:MiraWorkspace
  if ($place -eq $root) { $place = 'workspace' }
  elseif ($place.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    $place = 'workspace' + $place.Substring($root.Length)
  }

  $width = [Math]::Max(1, $Host.UI.RawUI.WindowSize.Width - 2)
  $branch = ''
  if ($width -ge 16 -and $PWD.Provider.Name -eq 'FileSystem' -and (Get-Command git.exe -CommandType Application -ErrorAction Ignore)) {
    try { $branch = git.exe symbolic-ref --quiet --short HEAD 2>$null }
    finally { $global:LASTEXITCODE = $previousExit }
  }
  function ShortLabel([string]$value, [int]$limit) {
    $value = $value -replace '\p{Cc}', ''
    if ($Host.UI.RawUI.LengthInBufferCells($value) -le $limit) { return $value }
    $tail = [Globalization.StringInfo]::ParseCombiningCharacters($value)
    foreach ($i in $tail) {
      $short = [string][char]0x2026 + $value.Substring($i)
      if ($Host.UI.RawUI.LengthInBufferCells($short) -le $limit) { return $short }
    }
    return ''
  }
  $suffix = ''
  if ($branch) {
    $left = [Math]::Max(9, [int]($width / 3))
    $suffix = '  ' + $esc + '[32m' + (ShortLabel $branch ($width - $left - 2))
    $width = $left
  }
  return [string]$esc + '[90m' + (ShortLabel $place $width) + $suffix + $esc + '[39m' + [Environment]::NewLine + $esc + '[38;5;173m' + [char]0x276F + $esc + '[39m '
}
`;
if (windows) env.MIRA_TERMINAL_ROOT = process.argv[2];
const args = windows ? ["-NoLogo", "-NoExit", "-Command", windowsPrompt] : ["-l"];
const child = pty.spawn(shell, args, {
  name: "xterm-256color", cwd: process.argv[2], cols: Number(process.argv[3]), rows: Number(process.argv[4]),
  env,
});
let pending = 0;
child.onData(data => {
  if (!process.connected) return;
  pending += data.length;
  if (pending >= 262144) child.pause();
  process.send({ data });
});
child.onExit(({exitCode}) => {
  if (process.connected) process.send({exitCode}, () => process.exit(0));
  else process.exit(0);
});
process.on("message", msg => {
  if (msg.type === "input") child.write(msg.data);
  if (msg.type === "resize") child.resize(msg.cols,msg.rows);
  if (msg.type === "ack") {
    pending -= msg.size;
    if (pending < 65536) child.resume();
  }
});
process.on("disconnect", () => {
  child.kill();
  setTimeout(() => process.exit(0), 1500).unref();
});
