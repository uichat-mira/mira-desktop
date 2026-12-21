/** Explicit Markdown destination. A fragment survives the normal Markdown
 * sanitizer without allowing a new executable URL scheme. It is never navigated. */
export const WORKSPACE_REFERENCE_PREFIX = "#mira-workspace/";

export function parseWorkspaceReference(href: unknown): string | null {
  if (typeof href !== "string" || !href.startsWith(WORKSPACE_REFERENCE_PREFIX) || href.length > 8192) return null;
  const encoded = href.slice(WORKSPACE_REFERENCE_PREFIX.length);
  if (encoded === ".") return ".";
  if (!encoded || /[?#\s]/u.test(encoded)) return null;
  try {
    const segments = encoded.split("/").map(segment => decodeURIComponent(segment));
    if (segments.some(segment =>
      !segment || segment === "." || segment === ".." ||
      /[\\/:*?"<>|\u0000-\u001f\u007f]/u.test(segment) ||
      /[. ]$/u.test(segment) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(segment)
    )) return null;
    return segments.join("/");
  } catch {
    return null;
  }
}

export const WORKSPACE_PRESENTATION = [
  "When delivering an existing workspace file or referring to a directory for the user, use a Markdown link to its actual workspace-relative path.",
  "Example: [pelican.svg](#mira-workspace/pelican.svg), [output directory](#mira-workspace/output).",
  "Use forward slashes, percent-encode spaces and reserved URL characters in each path segment, and use #mira-workspace/. for the root. Do not use absolute paths or parent traversal.",
  "Mira Desktop displays these as clickable file references with a file workbench, system opening and Save As for files. Do not invent files, link temporary files as finished deliverables, or require a separate delivery tool.",
].join("\n");

export type WorkspaceFileSource = {
  threadId: string;
  reference?: { messageId: string; href: string };
};

export type WorkspaceFileTarget = {
  source: WorkspaceFileSource;
  scopeKey: string;
  relativePath: string;
};

export type WorkspaceFileNode = {
  relativePath: string;
  kind: "file" | "directory";
  sizeBytes?: number;
};

export type WorkspaceFilePreview =
  | { kind: "text"; text: string }
  | { kind: "image"; dataUrl: string }
  | { kind: "document"; format: "docx" | "xlsx" | "pptx" | "pdf"; base64: string }
  | { kind: "unsupported" };

export type WorkspaceFileView = {
  target: WorkspaceFileTarget;
  node: WorkspaceFileNode;
  entries?: WorkspaceFileNode[];
  truncated?: boolean;
  preview?: WorkspaceFilePreview;
};

export type WorkspaceNativeAction = "reveal" | "open" | "saveAs" | "copyPath";

export function workspaceRelativePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return parseWorkspaceReference(WORKSPACE_REFERENCE_PREFIX + value.split("/").map(encodeURIComponent).join("/"));
  } catch {
    return null;
  }
}
