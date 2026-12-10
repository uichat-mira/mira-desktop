import fs from "node:fs";
import path from "node:path";
import type { Readable } from "node:stream";
import fg from "fast-glob";
import ignore from "ignore";
import { mcpBadRequest, mcpInternalError } from "../core/errors.js";

export const DEFAULT_WORKSPACE_IGNORE_PATTERNS = [
  ".git",
  ".git/**",
  "**/.git",
  "**/.git/**",
  "node_modules",
  "node_modules/**",
  "**/node_modules",
  "**/node_modules/**",
  "dist",
  "dist/**",
  "**/dist",
  "**/dist/**",
  "build",
  "build/**",
  "**/build",
  "**/build/**",
  "release",
  "release/**",
  "**/release",
  "**/release/**",
  ".artifacts",
  ".artifacts/**",
  "**/.artifacts",
  "**/.artifacts/**",
  "coverage",
  "coverage/**",
  "**/coverage",
  "**/coverage/**",
  "target",
  "target/**",
  "**/target",
  "**/target/**",
] as const;

export const normalizeWorkspaceRelativePath = (value: string) =>
  value.replace(/\\/g, "/");

export const escapeGlobPath = (value: string) =>
  normalizeWorkspaceRelativePath(value).replace(/([*?[\]{}()!+@])/g, "\\$1");

export const resolveWorkspaceIgnorePatterns = (
  _workspaceRoot: string,
  includeIgnored: boolean,
) => (includeIgnored ? [] : [...DEFAULT_WORKSPACE_IGNORE_PATTERNS]);

type DiscoveryOptions = {
  onlyFiles: boolean;
  signal?: AbortSignal;
  deadlineAt?: number;
  timeoutMessage?: string;
};

type IgnoreMatcher = ReturnType<typeof ignore>;
type IgnoreScope = { base: string; matcher: IgnoreMatcher; priority: number };
type DirectoryState = { scopes: IgnoreScope[] };
const MAX_IGNORE_FILE_BYTES = 8 * 1024 * 1024;

const normalizeCandidate = (value: string) => {
  const relative = normalizeWorkspaceRelativePath(value).replace(/^\.\//u, "");
  if (path.posix.isAbsolute(relative) || /^[A-Za-z]:/u.test(relative) ||
      relative.split("/").some((segment) => segment === "..")) {
    throw mcpBadRequest("Discovery path must stay inside workspace root");
  }
  return relative === "." ? "" : relative;
};

const lstatIfPresent = async (absolute: string) => {
  try { return await fs.promises.lstat(absolute); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
};

const readIgnoreFile = async (absolute: string) => {
  const stat = await lstatIfPresent(absolute);
  if (!stat?.isFile() || stat.isSymbolicLink()) return undefined;
  if (stat.size > MAX_IGNORE_FILE_BYTES) {
    throw mcpInternalError("Workspace ignore file exceeds the 8 MiB limit");
  }
  return await fs.promises.readFile(absolute, "utf8");
};

const assertDiscoveryActive = (options: DiscoveryOptions) => {
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error ? options.signal.reason : new Error("File discovery cancelled");
  }
  if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) {
    throw mcpInternalError(options.timeoutMessage ?? "File discovery timed out");
  }
};

const matchesScopes = (scopes: IgnoreScope[], relative: string, directory: boolean) => {
  let ignored = false;
  // Scope lists are ordered by rule family, then by directory depth.
  for (const { base, matcher } of scopes) {
    const local = (base ? relative.slice(base.length + 1) : relative) + (directory ? "/" : "");
    const result = matcher.test(local);
    if (result.ignored) ignored = true;
    else if (result.unignored) ignored = false;
  }
  return ignored;
};

/** One logical workspace owns visibility, regardless of the host repository or
 * content-search provider. The ignore library owns pattern interpretation;
 * Mira only supplies directory scope and precedence. Parent directories must
 * be visible before a child's rules can participate.
 */
const createWorkspaceVisibility = (
  workspaceRoot: string,
  includeIgnored: boolean,
  options: DiscoveryOptions,
) => {
  const defaults = ignore({ ignorecase: false }).add(DEFAULT_WORKSPACE_IGNORE_PATTERNS);
  const directories = new Map<string, Promise<DirectoryState | undefined>>();
  const isDefaultIgnored = (relative: string, directory: boolean) =>
    !includeIgnored && defaults.ignores(relative + (directory ? "/" : ""));

  const loadDirectory = async (relative: string): Promise<DirectoryState | undefined> => {
    assertDiscoveryActive(options);
    let scopes: IgnoreScope[] = [];
    if (relative) {
      const parent = path.posix.dirname(relative);
      const state = await directory(parent === "." ? "" : parent);
      if (!state || isDefaultIgnored(relative, true) ||
          (!includeIgnored && matchesScopes(state.scopes, relative, true))) return undefined;
      scopes = state.scopes;
      // A static glob base can otherwise traverse symlinks even with fast-glob's
      // followSymbolicLinks=false. Never enumerate through such a directory.
      const stat = await lstatIfPresent(path.join(workspaceRoot, relative));
      if (!stat?.isDirectory() || stat.isSymbolicLink()) return undefined;
    }
    if (includeIgnored) return { scopes };
    const absolute = path.join(workspaceRoot, relative);
    const gitMarker = await lstatIfPresent(path.join(absolute, ".git"));
    let localExclude: string | undefined;
    let repository = false;
    if (gitMarker?.isDirectory() && !gitMarker.isSymbolicLink()) {
      repository = (await lstatIfPresent(path.join(absolute, ".git", "HEAD")))?.isFile() === true;
      if (repository) {
        const info = await lstatIfPresent(path.join(absolute, ".git", "info"));
        if (info?.isDirectory() && !info.isSymbolicLink()) {
          localExclude = await readIgnoreFile(path.join(absolute, ".git", "info", "exclude"));
        }
      }
    } else if (gitMarker?.isFile() && !gitMarker.isSymbolicLink()) {
      repository = /^gitdir:/u.test((await readIgnoreFile(path.join(absolute, ".git"))) ?? "");
    }
    // Nested repository Git rules are independent. Workspace-owned .ignore
    // and .rgignore rules still apply, as does visibility of the entry itself.
    if (repository) scopes = scopes.filter((scope) => scope.priority !== 0);
    const ruleFiles = [
      [".gitignore", 0], [".ignore", 1], [".rgignore", 2],
    ] as const;
    const localScopes: IgnoreScope[] = [];
    for (const [name, priority] of ruleFiles) {
      const content = await readIgnoreFile(path.join(absolute, name));
      const patterns = priority === 0 ? [localExclude, content] : [content];
      const present = patterns.filter((item): item is string => item !== undefined);
      if (present.length) localScopes.push({
        base: relative, priority, matcher: ignore({ ignorecase: false }).add(present.join("\n")),
      });
    }
    return { scopes: [...scopes, ...localScopes].sort((left, right) => left.priority - right.priority) };
  };

  const directory = (relative: string) => {
    let pending = directories.get(relative);
    if (!pending) {
      pending = loadDirectory(relative);
      directories.set(relative, pending);
    }
    return pending;
  };

  const visible = async (relative: string, isDirectory: boolean) => {
    const parent = path.posix.dirname(relative);
    const state = await directory(parent === "." ? "" : parent);
    return Boolean(state && !isDefaultIgnored(relative, isDirectory) &&
      (includeIgnored || !matchesScopes(state.scopes, relative, isDirectory)));
  };
  return { directory, visible };
};

/** Discover the same candidates for list, glob and both grep providers.
 * Static bases and returned candidates are checked before content is opened.
 * The workspace's default excludes also prune normal fast-glob traversal.
 */
export const discoverWorkspacePaths = async (
  workspaceRoot: string,
  pattern: string,
  includeIgnored: boolean,
  options: DiscoveryOptions,
): Promise<string[]> => {
  const visibility = createWorkspaceVisibility(workspaceRoot, includeIgnored, options);
  // Prune invisible directories before the walker reads them. This is a
  // fast-glob filesystem adapter, not a second traversal or ignore engine.
  type ReadCallback = (error: NodeJS.ErrnoException | null, entries: string[] | fs.Dirent[]) => void;
  const readdir = ((
    absolute: string,
    optionsOrCallback: { withFileTypes: true } | ReadCallback,
    callback?: ReadCallback,
  ) => {
    const done = typeof optionsOrCallback === "function" ? optionsOrCallback : callback!;
    void (async () => {
      const relative = normalizeCandidate(path.relative(workspaceRoot, absolute));
      if (!await visibility.directory(relative)) return [];
      assertDiscoveryActive(options);
      return typeof optionsOrCallback === "function"
        ? await fs.promises.readdir(absolute)
        : await fs.promises.readdir(absolute, optionsOrCallback);
    })().then((entries) => done(null, entries), (error) => done(error, []));
  }) as fg.FileSystemAdapter["readdir"];
  const globOptions = {
    cwd: workspaceRoot,
    onlyFiles: options.onlyFiles,
    dot: true,
    unique: true,
    suppressErrors: false,
    followSymbolicLinks: false,
    fs: { readdir },
    ignore: resolveWorkspaceIgnorePatterns(workspaceRoot, includeIgnored),
  };
  const matches = new Set<string>();
  for (const task of fg.generateTasks(pattern, globOptions)) {
    assertDiscoveryActive(options);
    if (!await visibility.directory(normalizeCandidate(task.base))) continue;
    const stream = fg.stream(task.patterns, { ...globOptions, objectMode: true }) as Readable;
    const abort = () => stream.destroy(
      options.signal?.reason instanceof Error ? options.signal.reason : new Error("File discovery cancelled"),
    );
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = options.deadlineAt === undefined ? undefined : setTimeout(
      () => stream.destroy(mcpInternalError(options.timeoutMessage ?? "File discovery timed out")),
      Math.max(1, options.deadlineAt - Date.now()),
    );
    try {
      for await (const entry of stream as AsyncIterable<fg.Entry>) {
        assertDiscoveryActive(options);
        const relative = normalizeCandidate(entry.path);
        if (!relative || (options.onlyFiles && !entry.dirent.isFile())) continue;
        if (await visibility.visible(relative, entry.dirent.isDirectory())) matches.add(relative);
      }
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      stream.destroy();
    }
  }
  assertDiscoveryActive(options);
  return [...matches];
};
