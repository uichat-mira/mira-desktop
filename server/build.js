import { stageEmbeddings } from "./scripts/stage-embeddings.mjs";
import { connectorPackages, stagedSkillDirectory } from "./src/mcp/connector-packages.ts";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeAppMetaJsons } from "../scripts/app-meta-generator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");
const outputDir = path.join(projectRoot, ".artifacts", "server-bundle");
const outputNodeModules = path.join(outputDir, "node_modules");
const swaggerUiEntry = createRequire(import.meta.url).resolve("@fastify/swagger-ui");
const swaggerUiBundle = "swagger-ui/lib/index";
const swaggerUiModule = `./${swaggerUiBundle}.cjs`;
const pnpmStore = path.join(projectRoot, "node_modules", ".pnpm");
const pnpmVirtualNodeModules = path.join(pnpmStore, "node_modules");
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

function copySkillsDir() {
  const skillsSource = path.join(__dirname, "src", "skills");
  const skillsDest = path.join(outputDir, "skills");

  const packages = JSON.parse(fs.readFileSync(path.join(skillsSource, "bundled-files.json"), "utf8"));
  for (const [directory, files] of Object.entries(packages)) {
    for (const file of files) {
      const relative = directory + "/" + file;
      const source = path.join(skillsSource, relative);
      if (relative.split("/").some(part => !part || part.startsWith(".") || part.includes("\\") || part.includes(":")) ||
          fs.realpathSync(source) !== source || !fs.statSync(source).isFile()) {
        throw new Error("Invalid bundled Skill resource: " + relative);
      }
      const target = path.join(skillsDest, relative);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.copyFileSync(source, target);
    }
  }
  console.log(`Copied built-in Skill resources: ${skillsDest}`);
}

function copyStaticDir() {
  const staticSource = path.join(__dirname, "static");
  const staticDest = path.join(outputDir, "static");
  const swaggerUiPackageSource = path.dirname(swaggerUiEntry);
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

  fs.copyFileSync(brandingLogoSource, path.join(staticDest, "logo.png"));
  fs.cpSync(path.join(swaggerUiPackageSource, "static"), path.join(outputDir, "swagger-ui", "static"), {
    recursive: true,
  });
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

function copyPackage(packageName, source = resolveInstalledPackageSource(packageName)) {
  const serverPackage = readPackageJson(__dirname);
  const version = serverPackage.dependencies?.[packageName];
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

function copyPackageTree(packageName, copied = new Set(), parent = __dirname) {
  if (copied.has(packageName)) {
    return;
  }

  copied.add(packageName);
  // pnpm's hoisted links can point at a different major than the consumer uses.
  const from = createRequire(path.join(parent, "package.json"));
  const manifest = from.resolve.paths(packageName + "/package.json")
    .map(dir => path.join(dir, packageName, "package.json"))
    .find(file => fs.existsSync(file));
  if (!manifest) throw new Error(`Cannot find ${packageName} from ${parent}`);
  const source = path.dirname(fs.realpathSync(manifest));
  copyPackage(packageName, source);
  const packageJson = readPackageJson(source);
  for (const dependencyName of Object.keys(packageJson.dependencies ?? {})) {
    copyPackageTree(dependencyName, copied, source);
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
  if (targetPlatform === "darwin") {
    // A clean install can ship this helper as 0644. Set the payload mode independently of dev startup.
    fs.chmodSync(path.join(prebuildsRoot, nodePtyPrebuildName, "spawn-helper"), 0o755);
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
      "better-sqlite3": serverPackage.dependencies["better-sqlite3"],
      jsdom: serverPackage.dependencies.jsdom,
      "playwright-core": serverPackage.dependencies["playwright-core"],
      sharp: serverPackage.dependencies.sharp,
      "@earendil-works/pi-images": serverPackage.dependencies["@earendil-works/pi-images"],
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
copySkillsDir();
copyStaticDir();
stageEmbeddings(outputDir);

const wenshu = path.join(projectRoot, "packages/wenshu");
const documents = path.join(outputDir, "wenshu");
for (const pkg of connectorPackages) {
  const target = stagedSkillDirectory(outputDir, pkg);
  fs.cpSync(pkg.directory, target, { recursive: true });
}
fs.cpSync(path.join(wenshu, "python"), path.join(documents, "python"), {
  recursive:true,
  filter:file => fs.statSync(file).isDirectory() || file.endsWith(".py"),
});
for (const name of ["requirements.txt","requirements.lock"]) {
  fs.copyFileSync(path.join(wenshu, name), path.join(documents, name));
}

build({
  entryPoints: {
    server: path.join(__dirname, "src/index.ts"),
    // The plugin resolves ../static from its routes module. Preserve that layout
    // without enabling the additional wildcard route registered by baseDir.
    [swaggerUiBundle]: swaggerUiEntry,
    "wenshu/pptx-sdk": path.join(wenshu, "src/pptx-sdk.cjs"),
    "wenshu/deck": path.join(wenshu, "src/deck.js"),
    "wenshu-mcp": path.join(wenshu, "src/bin.js"),
    "atlas-index": path.join(__dirname, "src/atlas/index-worker.ts"),
  },
  define: { __SERVER_BUNDLED__: "true", __WENSHU_BUNDLED__: "true", __WECOM_OFFICE_BUNDLED__: "true", __FEISHU_OFFICE_BUNDLED__: "true" },
  bundle: true,
  platform: "node",
  format: "cjs",
  outdir: outputDir,
  outExtension: { ".js": ".cjs" },
  absWorkingDir: __dirname,
  alias: { "@fastify/swagger-ui": swaggerUiModule },
  external: [
    swaggerUiModule,
    "./pptx-sdk.cjs",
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
    copyPackage("better-sqlite3");
    copyPackageTree("jsdom");
    copyPackage("playwright-core");
    copyPackage("sharp");
    copyPackage("@earendil-works/pi-images");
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
