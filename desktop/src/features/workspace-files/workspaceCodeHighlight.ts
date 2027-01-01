import type { ThemedToken } from "shiki";

// The preview is not an editor. Bound synchronous tokenization and DOM size,
// independently of the backend's larger text-read limit.
const MAX_HIGHLIGHT_CHARS = 64 * 1024;
const MAX_HIGHLIGHT_LINES = 1500;
const MAX_LINE_CHARS = 2000;
const languages = {
  javascript: () => import("shiki/langs/javascript.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
};
type Language = keyof typeof languages;
const extensions: Readonly<Record<string, Language>> = {
  js: "javascript", mjs: "javascript", cjs: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", jsx: "jsx", tsx: "tsx",
  html: "html", htm: "html", css: "css", json: "json", md: "markdown",
  py: "python", sh: "shellscript", bash: "shellscript", zsh: "shellscript",
  yaml: "yaml", yml: "yaml", xml: "xml", sql: "sql", go: "go", rs: "rust", toml: "toml",
};

export function workspaceHighlightLanguage(path: string, text: string): Language | undefined {
  const ext = /\.([^.\/]+)$/.exec(path)?.[1].toLowerCase();
  if (!ext || !Object.hasOwn(extensions, ext) || text.length > MAX_HIGHLIGHT_CHARS) return;
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > MAX_HIGHLIGHT_LINES || lines.some(line => line.length > MAX_LINE_CHARS)) return;
  return extensions[ext];
}

async function createHighlighter() {
  const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
    import("shiki/core"), import("shiki/engine/javascript"),
  ]);
  return createHighlighterCore({
    engine: createJavaScriptRegexEngine(),
    themes: [import("shiki/themes/gruvbox-light-soft.mjs"), import("shiki/themes/gruvbox-dark-soft.mjs")],
    langs: [],
  });
}
let highlighter: ReturnType<typeof createHighlighter> | undefined;
const loaded = new Map<Language, Promise<void>>();

export async function highlightWorkspaceCode(text: string, lang: Language): Promise<ThemedToken[][]> {
  const engine = await (highlighter ??= createHighlighter());
  let pending = loaded.get(lang);
  if (!pending) {
    pending = engine.loadLanguage(languages[lang]());
    loaded.set(lang, pending);
  }
  await pending;
  return engine.codeToTokens(text, {
    lang,
    themes: { light: "gruvbox-light-soft", dark: "gruvbox-dark-soft" },
  }).tokens;
}
