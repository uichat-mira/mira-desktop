import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.join(__dirname, "..");

const args = process.argv.slice(2);
const shouldGenerate = args.includes("--test") || args.includes("--force");

const reportTargets = [
  {
    scope: "client",
    sourceDir: path.join(projectRoot, "desktop", "test-report"),
    targetDir: path.join(projectRoot, "server", "client-coverage"),
  },
  {
    scope: "server",
    sourceDir: path.join(projectRoot, "server", "test-report"),
    targetDir: path.join(projectRoot, "server", "server-coverage"),
  },
];

const reportFiles = ["test-report.json", "coverage-report.json"];

function reportExists(reportDir) {
  return reportFiles.every((filename) =>
    fs.existsSync(path.join(reportDir, filename)),
  );
}

function copyReports(sourceDir, targetDir, scope) {
  if (!fs.existsSync(sourceDir)) {
    throw new Error(`Missing ${scope} official report directory: ${sourceDir}`);
  }

  fs.mkdirSync(targetDir, { recursive: true });

  for (const filename of reportFiles) {
    const sourcePath = path.join(sourceDir, filename);
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing ${scope} report file: ${sourcePath}`);
    }
    fs.copyFileSync(sourcePath, path.join(targetDir, filename));
  }
}

function generateOfficialReports() {
  console.log("[dev:coverage] Generating official full-run test reports...");
  execFileSync(process.execPath, ["scripts/generate-test-report.js"], {
    cwd: projectRoot,
    stdio: "inherit",
  });
}

function syncReportsToBackend() {
  console.log("[dev:coverage] Syncing existing official reports...");
  for (const target of reportTargets) {
    // Keep the static mount available so explicit report generation works
    // during a running dev session, even on a fresh checkout.
    fs.mkdirSync(target.targetDir, { recursive: true });
    if (!reportExists(target.sourceDir)) {
      if (shouldGenerate) {
        throw new Error(`Missing ${target.scope} official report artifacts after generation`);
      }
      console.log(`[dev:coverage] No ${target.scope} official report. Run pnpm test:report to generate it.`);
      continue;
    }
    copyReports(target.sourceDir, target.targetDir, target.scope);
    console.log(`[dev:coverage] Synced ${target.scope} report JSON to ${target.targetDir}`);
  }
}

function main() {
  if (shouldGenerate) generateOfficialReports();
  syncReportsToBackend();
}

main();
