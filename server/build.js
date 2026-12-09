import { build } from "esbuild";
import { execFileSync, execSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { parse as parseYaml } from "yaml";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAppMetaJsons } from "../scripts/app-meta-generator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");
const outputDir = path.join(projectRoot, ".artifacts", "server-bundle");
const outputNodeModules = path.join(outputDir, "node_modules");
const pnpmStore = path.join(projectRoot, "node_modules", ".pnpm");
const pnpmVirtualNodeModules = path.join(pnpmStore, "node_modules");
const piRuntimeName = "@ui-chat-mira/pi-coding-runtime";
const targetPlatform = process.platform;
const targetArch = process.arch;
const nodePtyPrebuildName = `${targetPlatform}-${targetArch}`;
const sharpPlatformPackage = `@img/sharp-${targetPlatform}-${targetArch}`;
const sharpLibvipsPackage = `@img/sharp-libvips-${targetPlatform}-${targetArch}`;
const sqliteVecPlatform = targetPlatform === "win32" ? "windows" : targetPlatform;
const sqliteVecPlatformPackage = `sqlite-vec-${sqliteVecPlatform}-${targetArch}`;

function readPackageJson(packageDir) {
  return JSON.parse(
    fs.readFileSync(path.join(packageDir, "package.json"), "utf-8"),
  );
}

function writeAppMetaJson() {
  writeAppMetaJsons(projectRoot, [path.join(outputDir, "app-meta.json")]);
}

function copyToolsDir() {
  const toolsSource = path.join(__dirname, "tools");
  const toolsDest = path.join(outputDir, "tools");

  if (!fs.existsSync(toolsSource)) {
    return;
  }

  fs.cpSync(toolsSource, toolsDest, { recursive: true, dereference: true });
  console.log(`Copied built-in tools: ${toolsDest}`);
}

function copySkillsDir() {
  const skillsSource = path.join(__dirname, "src", "skills");
  const skillsDest = path.join(outputDir, "skills");

  if (!fs.existsSync(skillsSource)) {
    return;
  }

  fs.cpSync(skillsSource, skillsDest, {
    recursive: true,
    dereference: true,
    filter: (source) => {
      if (fs.statSync(source).isDirectory()) return true;
      const extension = path.extname(source).toLowerCase();
      const relative = path.relative(skillsSource, source).split(path.sep).join("/");
      // The XLSX domain tool executes only these trusted bundled MiniMax
      // resources via the managed runtime. Keep the general Skill asset
      // whitelist unchanged; never auto-bundle arbitrary package executables.
      if (relative.startsWith("xlsx/templates/minimal_xlsx/")) {
        return relative.endsWith(".xml") || relative.endsWith(".rels");
      }
      if (["xlsx/scripts/xlsx_pack.py", "xlsx/scripts/formula_check.py",
           "xlsx/scripts/libreoffice_recalc.py", "xlsx/LICENSE.minimax-xlsx"].includes(relative)) return true;
      return [".md", ".txt", ".json", ".yaml", ".yml"].includes(extension);
    },
  });
  console.log(`Copied built-in Skill resources: ${skillsDest}`);
}

function copyStaticDir() {
  const staticSource = path.join(__dirname, "static");
  const staticDest = path.join(outputDir, "static");
  const swaggerUiPackageSource = resolveInstalledPackageSource("@fastify/swagger-ui");
  const brandingLogoSource = path.join(
    projectRoot,
    "desktop",
    "src",
    "assets",
    "branding",
    "uichat-logo-icon.png",
  );

  if (!fs.existsSync(staticSource)) {
    fs.mkdirSync(staticDest, { recursive: true });
  } else {
    fs.cpSync(staticSource, staticDest, { recursive: true, dereference: true });
  }

  if (!fs.existsSync(brandingLogoSource)) {
    throw new Error(`Missing branding logo: ${brandingLogoSource}`);
  }

  if (!swaggerUiPackageSource) {
    throw new Error("Cannot find installed package for @fastify/swagger-ui");
  }

  const swaggerUiLogoSource = path.join(swaggerUiPackageSource, "logo.svg");
  if (!fs.existsSync(swaggerUiLogoSource)) {
    throw new Error(`Missing Swagger UI logo: ${swaggerUiLogoSource}`);
  }

  fs.copyFileSync(brandingLogoSource, path.join(staticDest, "logo.png"));
  fs.copyFileSync(swaggerUiLogoSource, path.join(staticDest, "logo.svg"));
  console.log(`Copied static assets: ${staticDest}`);
}

function resolveInstalledPackageSource(packageName) {
  const virtualPackageJson = path.join(
    pnpmVirtualNodeModules,
    packageName,
    "package.json",
  );
  if (fs.existsSync(virtualPackageJson)) {
    return path.dirname(fs.realpathSync(virtualPackageJson));
  }

  const packageDirName = fs
    .readdirSync(pnpmStore)
    .find((name) => name.startsWith(`${packageName}@`));

  if (!packageDirName) {
    return null;
  }

  return path.join(pnpmStore, packageDirName, "node_modules", packageName);
}

function copyPackage(packageName) {
  const serverPackage = readPackageJson(__dirname);
  const version = serverPackage.dependencies?.[packageName];
  const source = resolveInstalledPackageSource(packageName);

  if (!source) {
    const suffix = version ? `@${version}` : "";
    throw new Error(`Cannot find installed pnpm package for ${packageName}${suffix}`);
  }
  const destination = path.join(outputNodeModules, packageName);

  if (!fs.existsSync(source)) {
    throw new Error(`Cannot find package ${packageName} at ${source}`);
  }

  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.rmSync(destination, { recursive: true, force: true });
  fs.cpSync(source, destination, { recursive: true, dereference: true });
  console.log(`Copied native package ${packageName}`);
}

function copyPackageTree(packageName, copied = new Set()) {
  if (copied.has(packageName)) {
    return;
  }

  copied.add(packageName);
  const source = resolveInstalledPackageSource(packageName);
  if (!source) {
    throw new Error(`Cannot find installed package ${packageName}`);
  }

  copyPackage(packageName);
  const packageJson = readPackageJson(source);
  for (const dependencyName of Object.keys(packageJson.dependencies ?? {})) {
    copyPackageTree(dependencyName, copied);
  }
}

// The official Coding Agent exports only ESM. Keep its complete npm package
// layout and use pnpm's hoisted installer to produce relocatable physical
// directories (Electron/payload staging dereferences links).
function stagePiCodingRuntime() {
  const staging = path.join(projectRoot, ".artifacts", "pi-coding-runtime-install");
  const workspacePath = "packages/pi-coding-runtime";
  const source = path.join(projectRoot, workspacePath);
  const focusedPackage = path.join(staging, workspacePath);
  const rootLockPath = path.join(projectRoot, "pnpm-lock.yaml");
  const focusedLockPath = path.join(staging, "pnpm-lock.yaml");
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(focusedPackage, { recursive: true });
  try {
    fs.copyFileSync(rootLockPath, focusedLockPath);
    fs.writeFileSync(path.join(staging, "package.json"), JSON.stringify({
      private: true,
      packageManager: readPackageJson(projectRoot).packageManager,
    }));
    fs.writeFileSync(path.join(staging, "pnpm-workspace.yaml"), "packages:\n  - packages/pi-coding-runtime\n");
    for (const file of ["package.json", "index.js", "index.d.ts"]) {
      fs.copyFileSync(path.join(source, file), path.join(focusedPackage, file));
    }
    // pnpm 9 deploy with node-linker=hoisted ignores the workspace lock.
    // Prune a disposable copy via pnpm, then verify every tarball against
    // the canonical workspace lock before installing the focused graph.
    execSync("pnpm install --lockfile-only --prod --prefer-offline --no-frozen-lockfile --ignore-scripts", {
      cwd: staging, stdio: "inherit",
    });
    const rootLock = parseYaml(fs.readFileSync(rootLockPath, "utf8"));
    const focusedLock = parseYaml(fs.readFileSync(focusedLockPath, "utf8"));
    for (const [name, entry] of Object.entries(focusedLock.packages ?? {})) {
      if (!rootLock.packages?.[name] ||
          !isDeepStrictEqual(rootLock.packages[name].resolution, entry.resolution)) {
        throw new Error(`Pi Coding runtime dependency not pinned by workspace lock: ${name}`);
      }
    }
    execSync("pnpm install --prod --frozen-lockfile --prefer-offline --config.node-linker=hoisted --ignore-scripts", {
      cwd: staging, stdio: "inherit",
    });
    const destination = path.join(outputNodeModules, piRuntimeName);
    fs.mkdirSync(destination, { recursive: true });
    for (const file of ["package.json", "index.js", "index.d.ts"]) {
      fs.copyFileSync(path.join(focusedPackage, file), path.join(destination, file));
    }
    const dependencyRoot = path.join(staging, "node_modules");
    // CLI bin shims and pnpm metadata are not runtime modules. All remaining
    // packages must be physical directories, so relocation works on Windows.
    const isRuntimeFile = (file) => {
      const name = path.basename(file);
      if (name === ".bin" || name === ".pnpm" || name === ".modules.yaml" || name === ".pnpm-workspace-state-v1.json") return false;
      if (fs.lstatSync(file).isSymbolicLink()) {
        throw new Error(`Unexpected symbolic link in hoisted Pi runtime: ${file}`);
      }
      return true;
    };
    fs.cpSync(dependencyRoot, path.join(destination, "node_modules"), {
      recursive: true, filter: isRuntimeFile,
    });
    console.log("Staged native Pi Coding Agent ESM runtime");
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function pruneNodePtyRuntime() {
  const packageRoot = path.join(outputNodeModules, "node-pty");
  const prebuildsRoot = path.join(packageRoot, "prebuilds");
  for (const entry of fs.readdirSync(prebuildsRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== nodePtyPrebuildName) {
      fs.rmSync(path.join(prebuildsRoot, entry.name), { recursive: true, force: true });
    }
  }

  for (const directory of ["deps", "scripts", "src", "third_party", "typings"]) {
    fs.rmSync(path.join(packageRoot, directory), { recursive: true, force: true });
  }

  for (const entry of fs.readdirSync(path.join(prebuildsRoot, nodePtyPrebuildName))) {
    if (entry.endsWith(".pdb")) {
      fs.rmSync(path.join(prebuildsRoot, nodePtyPrebuildName, entry), { force: true });
    }
  }
  console.log(`Pruned node-pty to the ${nodePtyPrebuildName} runtime files`);
}

function writeBackendPackageJson() {
  const serverPackage = readPackageJson(__dirname);
  const sqliteVecPackageSource = resolveInstalledPackageSource("sqlite-vec");
  const sqliteVecPackage = sqliteVecPackageSource
    ? JSON.parse(
        fs.readFileSync(
          path.join(sqliteVecPackageSource, "package.json"),
          "utf-8",
        ),
      )
    : null;

  const backendPackage = {
    private: true,
    type: "commonjs",
    dependencies: {
      [piRuntimeName]: serverPackage.dependencies[piRuntimeName],
      "better-sqlite3": serverPackage.dependencies["better-sqlite3"],
      jsdom: serverPackage.dependencies.jsdom,
      "playwright-core": serverPackage.dependencies["playwright-core"],
      sharp: serverPackage.dependencies.sharp,
      "sqlite-vec": serverPackage.dependencies["sqlite-vec"],
      "node-pty": serverPackage.dependencies["node-pty"],
      bindings: "^1.5.0",
      "file-uri-to-path": "^1.0.0",
      ...(sqliteVecPackage?.optionalDependencies ?? {}),
    },
  };

  fs.writeFileSync(
    path.join(outputDir, "package.json"),
    `${JSON.stringify(backendPackage, null, 2)}\n`,
  );
}

fs.rmSync(outputDir, { recursive: true, force: true });
fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(outputNodeModules, { recursive: true });
writeBackendPackageJson();
writeAppMetaJson();
copyToolsDir();
copySkillsDir();
copyStaticDir();

build({
  entryPoints: [path.join(__dirname, "src/index.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path.join(outputDir, "server.cjs"),
  absWorkingDir: __dirname,
  external: [
    piRuntimeName,
    "better-sqlite3",
    "jsdom",
    "playwright-core",
    "sharp",
    "sqlite-vec",
    "node-pty",
  ],
})
  .then(() => {
    console.log("Server bundle completed, copying native modules...");
    stagePiCodingRuntime();
    copyPackage("better-sqlite3");
    copyPackageTree("jsdom");
    copyPackage("playwright-core");
    copyPackage("sharp");
    copyPackage("detect-libc");
    copyPackage("semver");
    copyPackage("@img/colour");
    copyPackage(sharpPlatformPackage);
    if (targetPlatform === "darwin" || targetPlatform === "linux") {
      copyPackage(sharpLibvipsPackage);
    }
    copyPackage("sqlite-vec");
    copyPackage(sqliteVecPlatformPackage);
    copyPackageTree("node-pty");
    pruneNodePtyRuntime();
    copyPackage("bindings");
    copyPackage("file-uri-to-path");
    execFileSync(process.execPath, ["-e", "require('node-pty')"], {
      cwd: outputDir,
      stdio: "inherit",
    });
    console.log("Verified staged node-pty can load with the build Node runtime");
    console.log("Server build completed successfully");
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
