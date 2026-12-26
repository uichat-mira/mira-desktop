import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const projectRoot = path.join(__dirname, "..");
export const artifactsRoot = path.join(projectRoot, ".artifacts");

export function removeDir(targetPath, label) {
  if (fs.existsSync(targetPath)) {
    try {
      fs.rmSync(targetPath, { recursive: true, force: true });
      console.log(`Removed ${label}: ${targetPath}`);
    } catch (error) {
      if (["EBUSY", "EPERM"].includes(error.code)) {
        console.warn(`Skipped locked ${label}: ${targetPath}`);
        return false;
      }

      throw error;
    }

    return true;
  }

  console.log(`No ${label} to clean: ${targetPath}`);
  return false;
}

export function cleanupArtifactsRoot() {
  return removeDir(artifactsRoot, "temporary .artifacts");
}

// Local builds follow the Node host; CI retains explicit target arguments.
export function resolveDesktopBuildTarget(explicitTarget, platform = process.platform, arch = process.arch) {
  if (explicitTarget) return explicitTarget.toLowerCase();
  if (platform === "win32" && arch === "x64") return "win";
  if (platform === "darwin" && arch === "x64") return "mac";
  if (platform === "darwin" && arch === "arm64") return "mac-arm64";
  throw new Error(`Unsupported desktop build host ${platform}/${arch}.`);
}
