// xterm and PTY input stay in the isolated preload world. Only mount,
// visibility and disposal cross the renderer bridge.
const fs = require("node:fs");
const path = require("node:path");
const { ipcRenderer } = require("electron");
const staged = path.join(__dirname,"terminal-assets");
const assets = fs.existsSync(staged) ? staged : path.resolve(__dirname,"../desktop/node_modules/@xterm");
const { Terminal } = require(path.join(assets,"xterm/lib/xterm.js"));
const { FitAddon } = require(path.join(assets,"addon-fit/lib/addon-fit.js"));
const css = fs.readFileSync(path.join(assets,"xterm/css/xterm.css"),"utf8");
const views = new Map();

// Mira uses space-separated RGB channels. xterm parses concrete CSS colors
// in the isolated world, outside of the renderer cascade.
function readTheme() {
  const root = getComputedStyle(document.documentElement);
  const token = name => root.getPropertyValue("--" + name).trim();
  const color = (name, alpha = 1) =>
    "rgba(" + token(name).split(/\s+/).join(",") + "," + alpha + ")";
  const theme = {
    background: color("color-surface-primary"),
    foreground: color("color-text-primary"),
    cursor: color("color-primary"),
    cursorAccent: color("color-surface-primary"),
    selectionBackground: color("color-primary", 0.27),
    selectionInactiveBackground: color("color-primary", 0.15),
    scrollbarSliderBackground: color("scrollbar-thumb", token("scrollbar-thumb-alpha")),
    scrollbarSliderHoverBackground: color("scrollbar-thumb-hover", token("scrollbar-thumb-hover-alpha")),
    scrollbarSliderActiveBackground: color("scrollbar-thumb-hover"),
  };
  for (const name of ["black","red","green","yellow","blue","magenta","cyan","white"]) {
    theme[name] = color("terminal-" + name);
    theme["bright" + name[0].toUpperCase() + name.slice(1)] = color("terminal-bright-" + name);
  }
  // Zsh's input marker uses indexed color 173 so it tracks live theme changes.
  theme.extendedAnsi = [];
  theme.extendedAnsi[173 - 16] = theme.cursor;
  return theme;
}

// ThemeProvider publishes these attributes after applying all preset tokens.
const themeObserver = new MutationObserver(() => {
  const theme = readTheme();
  for (const {term} of views.values()) term.options.theme = theme;
});

const send = (id,msg) => ipcRenderer.send("user-terminal:control",id,msg);
ipcRenderer.on("user-terminal:event",(_event,id,msg)=>{
  const view = views.get(id);
  if (!view) return;
  if (typeof msg.data === "string") {
    view.term.write(msg.data,()=>send(id,{type:"ack",size:msg.data.length}));
  } else {
    view.ended = true;
    view.term.options.disableStdin = true;
    view.term.write("\r\n\x1b[90m["+view.exitLabel+" "+Number(msg.exitCode)+"]\x1b[0m\r\n");
  }
});
function close(id) {
  const view = views.get(id);
  if (!view) return;
  views.delete(id);
  if (!views.size) themeObserver.disconnect();
  view.observer.disconnect();
  view.term.dispose();
  view.host.remove();
  send(id,{type:"close"});
}
async function mount(id,threadId,token,exitLabel) {
  const slot = document.getElementById(id);
  if (!slot) return;
  const root = getComputedStyle(document.documentElement);
  const fontFamily = root.getPropertyValue("--font-mono").trim().replace(/\s+/g, " ");
  const fontSize = parseFloat(root.getPropertyValue("--terminal-font-size"));
  const lineHeight = Number(root.getPropertyValue("--terminal-line-height"));
  // Fit only after the bundled mono face has stable character metrics.
  if (!views.has(id)) await document.fonts.load(fontSize + "px " + fontFamily);
  if (!slot.isConnected) return;
  const existing = views.get(id);
  if (existing) {
    if (existing.threadId !== threadId || existing.token !== token) throw new Error("Invalid terminal owner");
    slot.replaceChildren(existing.host);
    existing.fit.fit();
    if (!existing.ended) existing.term.focus();
    return existing.ready;
  }
  const host = document.createElement("div");
  host.style.cssText = "height:100%;width:100%;overflow:hidden";
  slot.replaceChildren(host);
  const shadow = host.attachShadow({mode:"closed"});
  const style = document.createElement("style");
  style.textContent = css;
  const body = document.createElement("div");
  body.style.cssText = "height:100%;width:100%";
  shadow.append(style,body);
  const term = new Terminal({
    cursorBlink: true, fontSize, fontFamily, lineHeight, minimumContrastRatio: 4.5,
    scrollback: 3000, theme: readTheme(), allowProposedApi: false,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(body);
  fit.fit();
  const observer = new ResizeObserver(()=>{
    if (host.clientWidth && host.clientHeight) fit.fit();
  });
  const view = {host,term,fit,observer,threadId,token,ended:false};
  if (!views.size) themeObserver.observe(document.documentElement, {
    attributeFilter: ["data-color-theme", "data-theme-mode", "class"],
  });
  views.set(id,view);
  observer.observe(host);
  term.onData(data=>{
    for (let i=0;i<data.length;i+=65536) send(id,{type:"input",data:data.slice(i,i+65536)});
  });
  term.onResize(({cols,rows})=>send(id,{type:"resize",cols,rows}));
  view.exitLabel = exitLabel;
  view.ready = ipcRenderer.invoke("user-terminal:open",id,threadId,token,{cols:term.cols,rows:term.rows})
    .then(()=>{
      if (views.get(id)!==view) return;
      send(id,{type:"resize",cols:term.cols,rows:term.rows});
      if (host.clientWidth) term.focus();
    }).catch(error=>{
      if (views.get(id)===view) close(id);
      throw error;
    });
  return view.ready;
}
module.exports = {mount,close};
