import path from "node:path";
import { componentCommands, type RuntimeComponentName } from "./dev-runtime.js";
import { probeTerminalRuntime } from "./dev-runtime-probe.js";

/** The existing probe is the only fact source: this module renders its result
 * for the Pi Durable environment section and reuses one result per
 * authorization environment instead of probing before every request. */
type ProbeResult = Awaited<ReturnType<typeof probeTerminalRuntime>>;
type ProbeItem = ProbeResult["components"][number];

/** The invoked command name, not an install path. A python component may be
 * satisfied by python3, and the model must run the command that exists. */
const commandName = (item: ProbeItem) => {
  const mapped = componentCommands[item.component as RuntimeComponentName];
  const invoked = item.executablePath
    ? path.basename(item.executablePath).replace(/\.(exe|cmd|bat)$/i, "")
    : "";
  return invoked || mapped || item.component;
};

const unverifiedLabel = (item: ProbeItem) =>
  item.status === "timeout"
    ? `${commandName(item)} (check timed out)`
    : item.status === "failed"
      ? `${commandName(item)} (check failed)`
      : commandName(item);

const renderManagedPython = (item: ProbeItem | undefined) => {
  // uv unavailable means there is no uv-managed inventory to describe at all.
  if (!item || item.status === "unavailable") return undefined;
  if (item.status === "available")
    return item.version
      ? `- uv-managed Python: ${item.version} installed for uv only, not on PATH`
      : "- uv-managed Python: installed for uv only, version unverified";
  if (item.status === "not-installed")
    return "- uv-managed Python: none installed (uv can install on demand; this is not a PATH python)";
  if (item.status === "timeout") return "- uv-managed Python: inventory check timed out";
  if (item.status === "failed") return "- uv-managed Python: inventory check failed";
  return "- uv-managed Python: inventory unverified";
};

/**
 * Render the bounded environment disclosure from actual probe output.
 * Verified components keep their verified version and provenance; present but
 * unrun, workspace-local and absent commands are disclosed as such so no
 * unverified state is reported as available.
 */
export function renderTerminalDevRuntimeFacts(runtime: ProbeResult) {
  const managed = runtime.components.find((item) => item.component === "managedPython");
  const components = runtime.components.filter(
    (item) => item.component !== "shell" && item.component !== "managedPython",
  );
  const local = components.filter((item) => item.source === "project");
  const missing = components.filter(
    (item) => item.source !== "project" && item.status === "unavailable",
  );
  const rest = components.filter(
    (item) => item.source !== "project" && item.status !== "unavailable",
  );
  const verified = rest.filter((item) => item.status === "available");
  const unverified = rest.filter((item) => item.status !== "available");
  const lines: string[] = [];
  for (const source of ["bundled", "system"] as const) {
    const items = verified.filter((item) => item.source === source);
    if (items.length)
      lines.push(
        // Bundled commands are prepended to the Terminal PATH after login
        // startup; system commands are resolved by that login PATH, which the
        // probe deliberately does not execute.
        `- verified ${source}${source === "system" ? " (login shell may resolve differently)" : ""}: ${items
          .map((item) => `${commandName(item)}${item.version ? " " + item.version : ""}`)
          .join(", ")}`,
      );
  }
  if (unverified.length)
    lines.push(`- present, not verified: ${unverified.map(unverifiedLabel).join(", ")}`);
  if (missing.length)
    lines.push(`- not on the Terminal PATH: ${missing.map(commandName).join(", ")}`);
  if (local.length)
    lines.push(`- workspace-local, not verified: ${local.map(commandName).join(", ")}`);
  const python = renderManagedPython(managed);
  if (python) lines.push(python);
  if (!lines.length)
    return "Terminal development tools: none of the expected commands were found on the Terminal PATH.";
  return [
    "Terminal development tools on the app Terminal PATH:",
    ...lines,
    ...(verified.length
      ? ["Run these through the terminal tool instead of re-checking them."]
      : []),
  ].join("\n");
}

const environmentKey = (workspaceRoot: string, shell: string) =>
  [
    workspaceRoot,
    shell,
    process.env.PATH ?? "",
    process.env.SHELL ?? "",
    process.env.VIRTUAL_ENV ?? "",
    process.env.CONDA_PREFIX ?? "",
    process.env.UV_PYTHON_INSTALL_DIR ?? "",
    process.env.UI_CHAT_DESKTOP_RESOURCES_ROOT ?? "",
    process.env.UI_CHAT_WORKSPACE_ROOT ?? "",
  ].join("\u0000");

export type TerminalDevRuntimeFacts = {
  /** Compact environment facts, probed once per authorization environment.
   * One scope (and its delegated Child) shares one instance. */
  environmentFacts: (input: { workspaceRoot?: string | null; shell: string }) => Promise<string>;
  /** Probe executions started by this instance; evidence and tests only. */
  probeCount: () => number;
};

export function createTerminalDevRuntimeFacts(
  probe: typeof probeTerminalRuntime = probeTerminalRuntime,
): TerminalDevRuntimeFacts {
  let current: { key: string; facts: Promise<string> } | undefined;
  let probes = 0;
  return {
    probeCount: () => probes,
    environmentFacts({ workspaceRoot, shell }) {
      const key = environmentKey(workspaceRoot ?? "", shell);
      if (current?.key !== key) {
        probes += 1;
        current = {
          key,
          facts: probe(shell, workspaceRoot ?? null).then(renderTerminalDevRuntimeFacts),
        };
      }
      return current.facts;
    },
  };
}
