import { Fragment, useEffect, useState, type CSSProperties } from "react";
import type { ThemedToken } from "shiki";
import { highlightWorkspaceCode, workspaceHighlightLanguage } from "./workspaceCodeHighlight";

export function WorkspaceTextPreview({ path, text }: { path: string; text: string }) {
  const language = workspaceHighlightLanguage(path, text);
  const [result, setResult] = useState<{ text: string; path: string; tokens: ThemedToken[][] }>();
  useEffect(() => {
    if (!language) return;
    let stale = false;
    void highlightWorkspaceCode(text, language).then(tokens => {
      if (!stale) setResult({ text, path, tokens });
    }).catch(error => {
      if (!stale) console.warn("Workspace syntax highlighting failed", error);
    });
    return () => { stale = true; };
  }, [path, text, language]);

  // Shiki returns logical lines; preserve the actual source line separators.
  // If a grammar's token projection cannot preserve the source, show the
  // original text rather than silently displaying different file contents.
  const lines = text.split(/(\r\n|\n|\r)/);
  const tokens = result?.text === text && result.path === path ? result.tokens : undefined;
  const exact = tokens && tokens.length === Math.ceil(lines.length / 2) &&
    tokens.every((line, i) => line.map(token => token.content).join("") === lines[i * 2]);

  return <div className="min-h-0 flex-1 overflow-auto p-4">
    <pre data-workspace-syntax={exact ? language : undefined} className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-text-primary">
      {exact ? tokens.map((line, i) => <Fragment key={i}>
        {line.map((token, j) => <span key={j}
          className="text-[var(--preview-token-light)] dark:text-[var(--preview-token-dark)]"
          style={{
            "--preview-token-light": token.htmlStyle?.color ?? "currentColor",
            "--preview-token-dark": token.htmlStyle?.["--shiki-dark"] ?? "currentColor",
          } as CSSProperties}>{token.content}</span>)}
        {lines[i * 2 + 1] ?? ""}
      </Fragment>) : text}
    </pre>
  </div>;
}
