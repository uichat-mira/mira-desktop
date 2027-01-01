import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function prepareMacDictation(destination) {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
  const sdk = spawnSync("/usr/bin/xcrun", ["--sdk", "macosx", "--show-sdk-version"], { encoding: "utf8" });
  if (sdk.status !== 0 || !(Number.parseInt(sdk.stdout, 10) >= 26)) {
    console.warn("Local dictation unavailable: building the helper requires macOS SDK 26 or later.");
    return;
  }
  const source = path.join(root, "server/src/speech/LocalDictation.swift");
  const output = path.join(destination, "speech/mira-dictation");
  if (fs.existsSync(output) && fs.statSync(output).mtimeMs >= fs.statSync(source).mtimeMs) return;
  fs.mkdirSync(path.dirname(output), { recursive: true });
  execFileSync("/usr/bin/xcrun", ["swiftc", "-O", "-parse-as-library", "-target", "arm64-apple-macosx26.0",
    source, "-o", output], { stdio: "inherit" });
}
