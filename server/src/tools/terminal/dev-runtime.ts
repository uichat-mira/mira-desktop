import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export type RuntimeComponentName = keyof typeof componentCommands;
type RuntimeSource = "project" | "bundled" | "system" | "unavailable";

type RuntimeManifestComponent = {
  component: RuntimeComponentName;
  version: string;
  runtimePath: string;
  architecture: string;
  runtimeSha256: string;
  binarySha256?: string;
  files?: Record<string, string>;
};

type RuntimeManifest = {
  version: number;
  platform: string;
  architecture: string;
  components: Record<RuntimeComponentName, RuntimeManifestComponent>;
  pathOrder: string[];
};

export type TerminalDevRuntimeComponentStatus = {
  component: RuntimeComponentName;
  source: RuntimeSource;
  version?: string;
  bundleIssue?: string;
  executablePath?: string;
};

export type TerminalDevRuntimeResolution = {
  resourcesRoot: string | null;
  manifestPath: string | null;
  manifestValid: boolean;
  pathEntries: string[];
  searchPath: string;
  privatePath: string;
  components: Record<RuntimeComponentName, TerminalDevRuntimeComponentStatus>;
};

export const componentCommands = {
  node: "node",
  npm: "npm",
  npx: "npx",
  git: "git",
  uv: "uv",
  ripgrep: "rg",
  uvx: "uvx",
  jq: "jq",
  bash: "bash",
  python: "python",
};

const expectedComponents = Object.keys(
  componentCommands,
) as RuntimeComponentName[];

const integrityCache = new Map<
  string,
  { mtimeMs: number; ctimeMs: number; size: number; sha256: string }
>();

const hasValidRuntimeIntegrity = (
  executablePath: string,
  expectedSha256: string,
) => {
  try {
    const stat = fs.statSync(executablePath);
    const cached = integrityCache.get(executablePath);
    if (
      cached?.mtimeMs === stat.mtimeMs &&
      cached.ctimeMs === stat.ctimeMs &&
      cached.size === stat.size &&
      cached.sha256 === expectedSha256
    ) {
      return true;
    }
    const digest = crypto.createHash("sha256");
    const chunk = Buffer.allocUnsafe(Math.min(stat.size, 1024 * 1024));
    const fd = fs.openSync(executablePath, "r");
    try {
      let count;
      while ((count = fs.readSync(fd, chunk)) > 0)
        digest.update(chunk.subarray(0, count));
    } finally {
      fs.closeSync(fd);
    }
    const actual = digest.digest("hex");
    integrityCache.set(executablePath, {
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      size: stat.size,
      sha256: actual,
    });
    return actual === expectedSha256;
  } catch {
    return false;
  }
};

const resolvePathValue = (
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
) =>
  Object.entries(env).find(([name]) => name.toLowerCase() === "path")?.[1] ??
  "";

const resolveResourcesRoot = (
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  explicitRoot?: string,
) => {
  if (explicitRoot?.trim()) return path.resolve(explicitRoot.trim());
  const configuredRoot = env.UI_CHAT_DESKTOP_RESOURCES_ROOT?.trim();
  if (configuredRoot) return path.resolve(configuredRoot);

  const cwdParent = path.resolve(process.cwd(), "..");
  if (
    fs.existsSync(path.join(cwdParent, "terminal-runtime", "manifest.json"))
  ) {
    return cwdParent;
  }
  return null;
};

const windows = process.platform === "win32";
const gitDir = windows
  ? "terminal-runtime/git/cmd"
  : "terminal-runtime/git/bin";
const usr = "terminal-runtime/git/usr/bin";
const bin = "terminal-runtime/bin";
const allowed = [
  "node-runtime",
  bin,
  gitDir,
  ...(windows ? ["terminal-runtime/git/mingw64/bin", usr] : []),
];
const bundledNames = expectedComponents.filter(
  (name) => name !== "python" && (windows || name !== "bash"),
);

function expectedPath(name: RuntimeComponentName) {
  const dir =
    name === "git"
      ? gitDir
      : name === "bash"
        ? usr
        : ["node", "npm", "npx"].includes(name)
          ? "node-runtime"
          : bin;
  const suffix = windows
    ? name === "npm" || name === "npx"
      ? ".cmd"
      : ".exe"
    : "";
  return dir + "/" + componentCommands[name] + suffix;
}

function inside(dir: string, file: string) {
  const rel = path.relative(dir, file);
  return (
    !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep)
  );
}

function executable(file: string) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function findCommand(command: string, dirs: string[]) {
  if (path.isAbsolute(command))
    return executable(command) ? command : undefined;
  const suffixes =
    windows && !path.extname(command) ? [".exe", ".cmd", ".bat"] : [""];
  for (const dir of dirs) {
    for (const suffix of suffixes) {
      const file = path.join(dir, command + suffix);
      if (path.isAbsolute(file) && executable(file)) return file;
    }
  }
}

function checkFile(root: string, relative: string, sha: string) {
  const file = path.resolve(root, relative);
  if (!inside(root, file)) return "invalid-manifest";
  try {
    if (!inside(fs.realpathSync(root), fs.realpathSync(file)))
      return "outside-bundle";
  } catch {
    return "missing";
  }
  if (!executable(file)) return "not-executable";
  return hasValidRuntimeIntegrity(file, sha) ? undefined : "checksum";
}

export function inspectTerminalDevRuntime(
  input: {
    env?: NodeJS.ProcessEnv;
    resourcesRoot?: string;
    systemPath?: string;
    excludeProjectTools?: boolean;
    workspaceRoot?: string | null;
  } = {},
): TerminalDevRuntimeResolution {
  const env = input.env ?? process.env;
  const root = resolveResourcesRoot(env, input.resourcesRoot);
  const manifestPath =
    root && path.join(root, "terminal-runtime/manifest.json");
  let manifest: RuntimeManifest | undefined;
  let issue: string | undefined;
  if (manifestPath) {
    try {
      const m: RuntimeManifest = JSON.parse(
        fs.readFileSync(manifestPath, "utf8"),
      );
      if (
        m.platform !== (windows ? "windows" : process.platform) ||
        m.architecture !== process.arch
      ) {
        issue = "wrong-target";
      } else if (
        m.version !== 1 ||
        JSON.stringify(m.pathOrder) !== JSON.stringify([...allowed, "system"])
      ) {
        issue = "invalid-manifest";
      } else manifest = m;
    } catch {
      issue = fs.existsSync(manifestPath)
        ? "invalid-manifest"
        : "missing-manifest";
    }
  }
  const issues = new Map<RuntimeComponentName, string>();
  const badDirs = new Set<string>();
  for (const name of bundledNames) {
    const entry = manifest?.components?.[name];
    const relative = expectedPath(name);
    let error = issue;
    if (root && manifest) {
      if (
        entry?.component !== name ||
        entry.runtimePath !== relative ||
        !entry.version
      )
        error = "invalid-manifest";
      else if (entry.architecture !== process.arch) error = "wrong-target";
      else {
        error = checkFile(root, relative, entry.runtimeSha256);
        if (!error && name === "git" && !windows) {
          error = checkFile(
            root,
            "terminal-runtime/git/libexec/git-core/git",
            entry.binarySha256 ?? "",
          );
        }
        if (!error && name === "bash") {
          const files = entry.files ?? {};
          if (!files[usr + "/msys-2.0.dll"] || !files[usr + "/msys-bz2-1.dll"])
            error = "invalid-manifest";
          for (const [file, hash] of Object.entries(files)) {
            error ??= checkFile(root, file, hash);
          }
        }
      }
    }
    if (error) {
      issues.set(name, error);
      badDirs.add(path.posix.dirname(relative));
    }
  }
  const pathEntries =
    root && manifest
      ? allowed
          .filter(
            (dir) =>
              !badDirs.has(dir) &&
              (!dir.includes("/git/") ||
                (!badDirs.has(gitDir) && !badDirs.has(usr))),
          )
          .map((dir) => path.join(root, dir))
          .filter((dir) => fs.existsSync(dir))
      : [];
  const workspace = input.workspaceRoot ?? env.UI_CHAT_WORKSPACE_ROOT;
  const virtual = env.VIRTUAL_ENV || env.CONDA_PREFIX;
  const isProject = (file: string) =>
    Boolean(
      (workspace && inside(workspace, file)) ||
        (virtual && inside(virtual, file)),
    );
  const dirs = (input.systemPath ?? resolvePathValue(env))
    .split(path.delimiter)
    .map((dir) => dir.replace(/^"|"$/g, ""))
    .filter(
      (dir) =>
        dir &&
        !(
          root &&
          allowed.some((d) => path.resolve(dir) === path.resolve(root, d))
        ),
    );
  const project = dirs.filter((dir) => path.isAbsolute(dir) && isProject(dir));
  if (virtual && path.isAbsolute(virtual)) {
    project.unshift(path.join(virtual, windows ? "Scripts" : "bin"));
    if (windows && env.CONDA_PREFIX === virtual) project.unshift(virtual);
  }
  const search = [
    ...(input.excludeProjectTools ? [] : new Set(project)),
    ...pathEntries,
    ...dirs.filter((dir) => !project.includes(dir)),
  ];
  const components = {} as TerminalDevRuntimeResolution["components"];
  for (const name of expectedComponents) {
    const file =
      findCommand(componentCommands[name], search) ??
      (name === "python" && !windows
        ? findCommand("python3", search)
        : undefined);
    const placeholder =
      file &&
      windows &&
      /[\\/](?:System32[\\/]bash|WindowsApps[\\/](?:bash|python3?))\.exe$/i.test(
        file,
      );
    const bundled =
      file &&
      root &&
      manifest &&
      file === path.join(root, expectedPath(name)) &&
      pathEntries.includes(path.dirname(file));
    const source =
      !file || placeholder
        ? "unavailable"
        : bundled
          ? "bundled"
          : isProject(file)
            ? "project"
            : "system";
    components[name] = {
      component: name,
      source,
      executablePath: source === "unavailable" ? undefined : file,
      bundleIssue: placeholder
        ? "placeholder"
        : (issues.get(name) ??
          (manifest &&
          bundledNames.includes(name) &&
          !pathEntries.includes(
            path.join(root!, path.posix.dirname(expectedPath(name))),
          )
            ? "group-disabled"
            : undefined)),
    };
  }
  return {
    resourcesRoot: root,
    manifestPath,
    manifestValid: !!manifest && !issues.size,
    pathEntries,
    privatePath: [...new Set(project), ...pathEntries].join(path.delimiter),
    searchPath: search.join(path.delimiter),
    components,
  };
}
export const resolveTerminalDevRuntimeEnvironment = (
  env: Record<string, string>,
  workspaceRoot?: string | null,
) => {
  const systemPath = resolvePathValue(env);
  const resolution = inspectTerminalDevRuntime({
    env,
    systemPath,
    workspaceRoot,
  });
  const mergedPath = resolution.searchPath;
  const normalizedEnv = Object.fromEntries(
    Object.entries(env).filter(([name]) => name.toLowerCase() !== "path"),
  );

  return {
    ...normalizedEnv,
    PATH: mergedPath,
    UI_CHAT_TERMINAL_PRIVATE_PATH: resolution.privatePath,
    UI_CHAT_TERMINAL_RUNTIME_MANIFEST: resolution.manifestPath ?? "",
    UI_CHAT_TERMINAL_RUNTIME_COMPONENTS: JSON.stringify(
      Object.fromEntries(
        Object.entries(resolution.components).map(([name, component]) => [
          name,
          component.source,
        ]),
      ),
    ),
  };
};

export const resolveTerminalRuntimeExecutable = (
  component: RuntimeComponentName,
  env: NodeJS.ProcessEnv = process.env,
) => {
  const result = inspectTerminalDevRuntime({ env, excludeProjectTools: true }).components[component];
  if (result.source === "project")
    return { source: "unavailable" as const, executablePath: undefined };
  return { ...result, source: result.source };
};

// Login and interactive startup files can move system tools ahead of the verified paths.
// Apply once, then respect PATH changes made inside the live session.
export function initializePosixPath(command: string) {
  return (
    'if [ -n "$UI_CHAT_TERMINAL_PRIVATE_PATH" ]; then export PATH="$UI_CHAT_TERMINAL_PRIVATE_PATH:$PATH"; fi; ' +
    command
  );
}
