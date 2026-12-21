"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { createHash, randomUUID } = require("node:crypto");
const { attachPluginPage } = require("./browser-plugin-page.cjs");

const MAX_PLUGINS = 20;

function check(ok, reason = "INVALID_PACKAGE") {
  if (!ok) throw new Error(reason);
}
function validSite(site) {
  try {
    const url = new URL(site);
    return url.origin === site && !url.hostname.includes("*") &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"));
  } catch { return false; }
}
function validate(pkg) {
  check(pkg && Object.keys(pkg).sort().join() === "id,name,permissions,script,selector,sites,version");
  check(typeof pkg.id === "string" && /^[a-z][a-z0-9-]{0,47}$/.test(pkg.id));
  check(typeof pkg.name === "string" && pkg.name.trim() && pkg.name.length <= 64);
  check(Number.isSafeInteger(pkg.version) && pkg.version > 0);
  check(Array.isArray(pkg.sites) && pkg.sites.length > 0 && pkg.sites.length <= 12 &&
    pkg.sites.every(validSite) && new Set(pkg.sites).size === pkg.sites.length, "INVALID_SITE");
  const permissions = pkg.permissions;
  check(Array.isArray(permissions) && permissions[0] === "read" && permissions[1] === "panel" &&
    (permissions.length === 2 || (permissions.length === 3 && permissions[2] === "storage")), "INVALID_PERMISSION");
  // Bounded simple selectors. No pseudo classes, nested selectors or arbitrary CSS.
  check(typeof pkg.selector === "string" && pkg.selector.length <= 160 &&
    pkg.selector.split(",").every(part => /^(?:[a-zA-Z][\w-]*|[.#][a-zA-Z][\w-]*|a\[href\*="[/\w.-]+"\])$/.test(part)));
  check(typeof pkg.script === "string" && pkg.script.trim() && pkg.script.length <= 32768);
  return pkg;
}

function execute(pkg, input) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "browser-plugin-worker.cjs"), {
      workerData: { script: pkg.script, input }, stdout: true, stderr: true,
    });
    const timer = setTimeout(() => finish(null), 1800);
    function finish(json) {
      clearTimeout(timer);
      worker.removeAllListeners("exit");
      void worker.terminate();
      try {
        const result = JSON.parse(json);
        check(result && Object.keys(result).every(k => ["lines", "state"].includes(k)));
        check(Array.isArray(result.lines) && result.lines.length <= 100 &&
          result.lines.every(line => typeof line === "string" && line.length <= 512));
        if (Object.hasOwn(result, "state")) {
          check(pkg.permissions.includes("storage") && typeof result.state === "string" && result.state.length <= 4096);
        }
        resolve(result);
      } catch { reject(new Error("PLUGIN_EXECUTION_FAILED")); }
    }
    worker.once("message", finish);
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}

// The site is chosen at review time. A user-supplied package cannot claim this identity.
function outline(sites) {
  return {
    id: "mira-outline", name: "页面目录", version: 1, sites,
    permissions: ["read", "panel"], selector: "h1,h2,h3",
    script: 'return {lines:rows.filter(t=>t.toLowerCase().includes(query.toLowerCase()))};',
  };
}

function preview(input, source = "user") {
  const pkg = validate(structuredClone(input));
  if (source === "builtin") {
    check(require("node:util").isDeepStrictEqual(pkg, outline(pkg.sites)), "INVALID_SOURCE");
  } else check((source === "user" || source === "assistant") && !pkg.id.startsWith("mira-"), "INVALID_SOURCE");
  const digest = createHash("sha256").update(JSON.stringify([source, pkg])).digest("hex");
  return { pkg, source, digest };
}

// Main only. Account selection comes from a live Browser Host lease. Never expose
// this object to a page. Approval binds the entire reviewed package, including source.
function createPluginHost({ root, resolveLease, allowedUrl }) {
  const profiles = new Map();
  const pages = new Map();

  function profile(owner) {
    if (profiles.has(owner)) return profiles.get(owner);
    const file = path.join(root, owner + ".json");
    const entries = new Map();
    let problem;
    try {
      if (fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(file, "utf8"));
        check(Array.isArray(saved) && saved.length <= MAX_PLUGINS);
        for (const item of saved) {
          const { pkg, source, digest } = preview(item.pkg, item.source);
          check(digest === item.digest && typeof item.enabled === "boolean" && !entries.has(pkg.id));
          check(Array.isArray(item.grants) && item.grants.every(site => pkg.sites.includes(site)));
          check(item.data && Object.entries(item.data).every(([site, value]) =>
            pkg.sites.includes(site) && typeof value === "string" && value.length <= 4096));
          if (item.previous) {
            const old = preview(item.previous.pkg, source);
            check(old.digest === item.previous.digest && old.pkg.id === pkg.id && old.pkg.version < pkg.version);
          }
          entries.set(pkg.id, item);
        }
      }
    } catch {
      entries.clear();
      problem = "PLUGIN_STORE_INVALID";
    }
    const state = { entries, problem, save(id, next) {
      check(!problem, problem);
      const copy = new Map(entries);
      if (next) copy.set(id, next);
      else copy.delete(id);
      check(copy.size <= MAX_PLUGINS, "PLUGIN_LIMIT");
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      const temp = file + "." + randomUUID();
      try {
        fs.writeFileSync(temp, JSON.stringify([...copy.values()]), { mode: 0o600, flag: "wx", flush: true });
        fs.renameSync(temp, file);
      } finally { fs.rmSync(temp, { force: true }); }
      if (next) entries.set(id, next);
      else entries.delete(id);
    }};
    profiles.set(owner, state);
    return state;
  }

  function attach(lease, owner, contents) {
    const account = profile(owner);
    const page = attachPluginPage({ contents, account, allowedUrl, execute });
    pages.set(lease, page);
    contents.once("destroyed", () => {
      page.close();
      pages.delete(lease);
    });
  }
  function current(lease) {
    resolveLease(lease);
    const page = pages.get(lease);
    check(page, "STALE_LEASE");
    return page;
  }
  function list(lease) {
    const page = current(lease);
    const { entries, problem } = page.account;
    return { problem, proposal: structuredClone(page.proposal), plugins: [...entries.values()].map(item => ({
      ...structuredClone(item.pkg), source: item.source, grants: [...item.grants],
      enabled: item.enabled, previousVersion: item.previous?.pkg.version,
      ...page.status(item),
    })) };
  }

  // The agent can test a pure transform or offer it for review. It never receives
  // existing code, storage, sampled page text or an installation capability.
  async function author(lease, site, action, assertCurrent) {
    const page = current(lease);
    const { id, pluginAction } = action;
    const existing = page.account.entries.get(id);
    const prior = page.proposal;
    const authorized = existing?.source === "assistant" && existing.grants.includes(site);
    if (pluginAction === "status") {
      return { pending: prior?.pkg.id === id, ...(authorized ? {
        installed: true, version: existing.pkg.version, enabled: existing.enabled,
        ...page.status(existing),
      } : { installed: false }) };
    }
    if (pluginAction === "withdraw") {
      check(prior?.pkg.id === id, "NO_PROPOSAL");
      page.proposal = undefined;
      return { withdrawn: true };
    }
    check(!existing || authorized, "ID_UNAVAILABLE");
    const { name, selector, script, version } = action;
    check(!existing || version > existing.pkg.version, "INVALID_VERSION");
    const candidate = preview({ id, name, selector, script, version, sites: [site], permissions: ["read","panel"] }, "assistant");
    const counts = await page.probe({ pkg: candidate.pkg, enabled: true, grants: [site], data: {} });
    assertCurrent();
    check(counts, "PAGE_CHANGED");
    check(current(lease) === page && prior === page.proposal &&
      existing === page.account.entries.get(id), "STALE_OPERATION");
    const diff = { from: existing?.pkg.version ?? null, version,
      selectorChanged: existing?.pkg.selector !== selector, scriptChanged: existing?.pkg.script !== script };
    if (pluginAction === "request") {
      check(!prior || prior.pkg.id === id, "PENDING_REVIEW");
      page.proposal = { ...candidate, ...counts, from: diff.from };
    }
    return { ...counts, ...diff, needsHumanReview: pluginAction === "request" };
  }

  async function change(lease, command, assertCurrent = () => {}) {
    const page = current(lease);
    const account = page.account;
    const { action, id } = command;
    const old = account.entries.get(id);
    const peers = () => [...pages.values()].filter(p => p.account === account);
    check(!account.problem, account.problem);
    const proposal = page.proposal;
    if (action === "dismiss") {
      check(proposal && proposal.digest === command.digest, "STALE_OPERATION");
      page.proposal = undefined;
      return list(lease);
    }
    if (action !== "install") check(old, "NOT_INSTALLED");
    if (action === "open") {
      await page.open(id);
      return list(lease);
    }
    let next;
    if (action === "install" || action === "update" || action === "rollback") {
      const back = action === "rollback";
      if (back) check(old.previous, "NO_ROLLBACK");
      const candidate = back ? preview(old.previous.pkg, old.source) : preview(command.pkg, command.source);
      const { pkg, source, digest } = candidate;
      check(pkg.id === id && (action !== "install" || !old), "ID_CONFLICT");
      check(!old || (source === old.source && (back || pkg.version > old.pkg.version)), "INVALID_VERSION");
      if (!back) check(command.approvedDigest === digest, "APPROVAL_REQUIRED");
      if (!back && source === "assistant") {
        check(proposal?.digest === digest && proposal.from === (old?.pkg.version ?? null), "STALE_OPERATION");
      }
      // A rollback never restores revoked sites or private storage privileges.
      if (back) check(pkg.permissions.every(p => old.pkg.permissions.includes(p)), "APPROVAL_REQUIRED");
      // An update may add approved origins, but only an explicit grant restores a revoked one.
      const grants = pkg.sites.filter(site => !old || old.grants.includes(site) ||
        (!back && !old.pkg.sites.includes(site)));
      const retainedData = () => pkg.permissions.includes("storage")
        ? Object.fromEntries(Object.entries(old?.data ?? {}).filter(([site]) => grants.includes(site)))
        : {};
      await execute(pkg, { rows: ["Example"], query: "", state: "" });
      check(current(lease) === page && account.entries.get(id) === old, "STALE_OPERATION");
      next = { ...candidate, grants, enabled: old?.enabled ?? true, data: retainedData(),
        previous: old && !back ? { pkg: old.pkg, digest: old.digest } : null };
      // Exercise the proposed version against live, approved pages before replacing the working one.
      for (const peer of peers()) {
        assertCurrent();
        await peer.probe(next);
      }
      check(current(lease) === page && account.entries.get(id) === old, "STALE_OPERATION");
      // A running tab may have saved fresh state during the asynchronous probes.
      next.data = retainedData();
    } else if (action === "disable" || action === "enable") {
      next = { ...old, enabled: action === "enable" };
    } else if (action === "grant") {
      const { site } = command;
      check(!old.grants.includes(site), "INVALID_SITE");
      let pkg = old.pkg;
      if (!pkg.sites.includes(site)) {
        check(old.source === "builtin", "INVALID_SITE");
        pkg = outline([...pkg.sites, site]);
      }
      next = { ...old, ...preview(pkg, old.source), grants: [...old.grants, site] };
    } else if (action === "revoke") {
      check(old.grants.includes(command.site), "INVALID_SITE");
      const data = { ...old.data };
      delete data[command.site];
      next = { ...old, grants: old.grants.filter(s => s !== command.site), data };
    } else check(action === "uninstall", "INVALID_ACTION");

    assertCurrent();
    if (command.source === "assistant") check(proposal === page.proposal, "STALE_OPERATION");
    account.save(id, next);
    for (const peer of peers()) {
      if (peer.proposal?.pkg.id === id) peer.proposal = undefined;
    }
    await Promise.all(peers().map(p => p.refresh(id)));
    return list(lease);
  }
  return { attach, list, change, preview, outline, author };
}
module.exports = { createPluginHost, preview, execute };
