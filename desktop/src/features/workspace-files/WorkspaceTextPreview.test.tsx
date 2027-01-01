// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { WorkspaceTextPreview } from "./WorkspaceTextPreview";
import { highlightWorkspaceCode, workspaceHighlightLanguage } from "./workspaceCodeHighlight";

test("real Shiki highlights source as inert React text with light and dark colors", async () => {
  const text = '<script>alert("not executed")</script>\r\n<div>鹈鹕</div>\r\n';
  const { container, rerender } = render(<WorkspaceTextPreview path="index.html" text={text}/>);
  await waitFor(() => expect(container.querySelector("pre")?.dataset.workspaceSyntax).toBe("html"));
  const pre = container.querySelector("pre")!;
  expect(pre.textContent).toBe(text);
  expect(pre.querySelector("script, div, iframe")).toBeNull();
  expect(pre.querySelector("span")?.style.getPropertyValue("--preview-token-light")).toMatch(/^#/);
  expect(pre.querySelector("span")?.style.getPropertyValue("--preview-token-dark")).toMatch(/^#/);
  rerender(<WorkspaceTextPreview path="note.txt" text="plain text"/>);
  expect(pre.textContent).toBe("plain text");
  expect(pre.querySelector("span")).toBeNull();
});

test("preview limits deliberately keep large or unknown source as plain text", () => {
  expect(workspaceHighlightLanguage("main.ts", "const x = 1")).toBe("typescript");
  expect(workspaceHighlightLanguage("note.txt", "const x = 1")).toBeUndefined();
  expect(workspaceHighlightLanguage("main.js", "x".repeat(2001))).toBeUndefined();
  expect(workspaceHighlightLanguage("main.js", "x\n".repeat(1501))).toBeUndefined();
  expect(workspaceHighlightLanguage("main.js", ("x".repeat(1000)+"\n").repeat(70))).toBeUndefined();
});

test("installed grammars preserve representative source without executing it", async () => {
  const samples = {
    "main.js":"const x = 1;", "main.ts":"const x: number = 1;", "main.jsx":"<div/>",
    "main.tsx":"<div>{1}</div>", "index.html":"<h1>Hello</h1>", "style.css":"body { color: red; }",
    "config.json":'{"ok":true}', "README.md":"# Hello", "main.py":"print('hello')",
    "run.sh":"echo hello", "config.yaml":"ok: true", "data.xml":"<root/>",
    "query.sql":"SELECT 1;", "main.go":"package main", "main.rs":"fn main() {}", "config.toml":"ok = true",
  };
  for (const [path, text] of Object.entries(samples)) {
    const lang = workspaceHighlightLanguage(path, text)!;
    const tokens = await highlightWorkspaceCode(text, lang);
    expect(tokens.map(line => line.map(token => token.content).join("")).join("\n"), path).toBe(text);
    expect(tokens.flat().some(token => token.htmlStyle?.color), path).toBe(true);
  }
}, 30000);

test("workspace preview uses Gruvbox Soft token colors on both Mira surfaces", async () => {
  const tokens = (await highlightWorkspaceCode("const bird = 12;", "typescript")).flat();
  const keyword = tokens.find(token => token.content === "const");
  expect(keyword?.htmlStyle?.color?.toUpperCase()).toBe("#AF3A03");
  expect(keyword?.htmlStyle?.["--shiki-dark"]?.toUpperCase()).toBe("#FE8019");
});
