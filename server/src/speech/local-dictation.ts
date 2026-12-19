import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { release } from "node:os";
import path from "node:path";
import { badRequest } from "@/utils/route-errors.js";

function executable() {
  if (process.platform !== "darwin" || process.arch !== "arm64" || Number.parseInt(release(), 10) < 25) return;
  const nodeDir = path.dirname(process.execPath);
  const root = path.basename(nodeDir) === "node-runtime"
    ? path.dirname(nodeDir)
    : path.resolve(process.cwd(), existsSync("pnpm-workspace.yaml") ? "." : "..", ".artifacts");
  const file = path.join(root, "speech", "mira-dictation");
  return existsSync(file) ? file : undefined;
}

function run(file: string, language?: string, pcm?: Buffer, signal?: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(file, language ? [language] : [], {
      signal, timeout: language ? 60000 : 8000, encoding: "utf8",
    }, (error, stdout) => {
      if (error) {
        reject(badRequest(error.code === 2 ? "系统未安装所选识别语言。" : "macOS 本地听写失败，请检查系统语音资源。"));
      } else resolve(stdout.trim());
    });
    child.stdin?.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(badRequest("无法读取听写音频。"));
    });
    child.stdin?.end(pcm);
  });
}

export async function localLanguages() {
  const file = executable();
  if (!file) return [];
  return (await run(file)).split("\n").filter(Boolean);
}

export async function transcribeLocal(language: string, pcm: Buffer, signal: AbortSignal) {
  const file = executable();
  if (!file || !language) throw badRequest("此设备无法使用 macOS 本地听写。");
  if (pcm.length % 2 || pcm.length > 16000 * 2 * 900) throw badRequest("听写音频格式或时长不正确。");
  const text = await run(file, language, pcm, signal);
  if (!text) throw badRequest("没有识别到文字。");
  return text;
}
