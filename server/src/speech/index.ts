import { trimTrailingSlash } from "@ui-chat-mira/core";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { speechSettings, type SpeechUpdate } from "@/db/repositories/speech-settings.repository.js";
import {
  ttsProviderConfigsRepository,
  type TtsProviderConfigRecord,
  type TtsProviderId,
} from "@/db/repositories/tts-provider-configs.repository.js";
import {
  ttsSynthesisJobsRepository,
} from "@/db/repositories/tts-synthesis-jobs.repository.js";
export type { TtsProviderId };

export type TtsVoiceSummary = {
  id: string;
  label: string;
  providerId: TtsProviderId;
};

type LocalSpeechRequest = {
  text: string;
  voice?: string;
  rate?: number;
  volume?: number;
};

type ResolvedBaseSynthesisRequest = {
  voice: string | null;
  rate: number;
  volume: number;
};

export type TtsService = ReturnType<typeof createTtsService>;

const MAC_PROVIDER_ID: TtsProviderId = "macos_builtin";
const WINDOWS_PROVIDER_ID: TtsProviderId = "windows_builtin";
const PIPER_PROVIDER_ID: TtsProviderId = "piper_local";
const API_PROVIDER_ID: TtsProviderId = "api_provider";
const speechResponseMimeTypes: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  opus: "audio/ogg",
  flac: "audio/flac",
  pcm: "audio/wav",
};

const ensureDir = async (targetPath: string) => {
  await fs.mkdir(targetPath, { recursive: true });
};

const findWorkspaceRoot = (startDir: string) => {
  let currentDir = path.resolve(startDir);

  while (true) {
    const hasWorkspaceMarker =
      fsSync.existsSync(path.join(currentDir, "runtime.config.cjs")) ||
      fsSync.existsSync(path.join(currentDir, "pnpm-workspace.yaml"));

    if (hasWorkspaceMarker) {
      return currentDir;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return path.resolve(startDir);
    }

    currentDir = parentDir;
  }
};

const resolveWorkspacePath = (...segments: string[]) =>
  path.join(findWorkspaceRoot(process.cwd()), ...segments);

const listManagedPiperExecutables = () => {
  const runtimeRoot = resolveWorkspacePath(
    ".local-runtimes",
    "piper",
    "windows-amd64",
  );
  if (!fsSync.existsSync(runtimeRoot)) {
    return [];
  }

  return fsSync
    .readdirSync(runtimeRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      path.join(runtimeRoot, entry.name, "extracted", "piper", "piper.exe"),
    )
    .reverse();
};

const runProcess = async (
  command: string,
  args: string[],
  options: {
    env?: NodeJS.ProcessEnv;
    stdinText?: string;
    cwd?: string;
    signal?: AbortSignal;
  } = {},
) => {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...options.env,
      },
      cwd: options.cwd,
      signal: options.signal,
      windowsHide: true,
    });

    const stderrChunks: Buffer[] = [];
    const stdoutChunks: Buffer[] = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.stdin.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") reject(error);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }

      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
      const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
      reject(
        new Error(
          stderr || stdout || `Process exited with code ${code ?? "unknown"}`,
        ),
      );
    });

    if (options.stdinText) {
      child.stdin.write(options.stdinText, "utf8");
    }
    child.stdin.end();
  });
};

const clampNumber = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const getConfigNumber = (config: Record<string, unknown>, key: string) => {
  const raw = config[key];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return Number.NaN;
};

const getApiProviderVoiceConfig = (config: Record<string, unknown>) => {
  const voice =
    typeof config.voice === "string" ? config.voice.trim() : "";
  const responseFormat =
    typeof config.responseFormat === "string" ? config.responseFormat.trim().toLowerCase() : "";
  const speed = getConfigNumber(config, "speed");

  return {
    voice,
    responseFormat: speechResponseMimeTypes[responseFormat] ? responseFormat : "mp3",
    speed:
      Number.isFinite(speed) && speed >= 0.25 && speed <= 4
        ? speed
        : 1,
  };
};

const buildOpenAiCompatibleSpeechUrl = (baseUrl: string) =>
  `${trimTrailingSlash(baseUrl)}/audio/speech`;

const getSpeechResponseMimeType = (
  responseFormat: string,
  contentType: string | null,
) => {
  const normalized = contentType?.trim();
  if (normalized) {
    return normalized;
  }

  return speechResponseMimeTypes[responseFormat] ?? "audio/mpeg";
};

const tryParseJsonObject = (value: string) => {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object") {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
};

const parseJson = <T>(value: string, fallback: T): T => {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
};

const validatePiperModelConfig = (config: Record<string, unknown>) => {
  const modelPath =
    typeof config.modelPath === "string" ? config.modelPath.trim() : "";

  if (!modelPath) throw new Error("Piper modelPath is required.");

  if (!fsSync.existsSync(modelPath)) {
    throw new Error(`Piper 语音包文件不存在: ${modelPath}`);
  }

  const modelConfigPath = `${modelPath}.json`;
  if (!fsSync.existsSync(modelConfigPath)) {
    throw new Error(`缺少 Piper 语音包配置文件: ${modelConfigPath}`);
  }

  const rawConfig = fsSync.readFileSync(modelConfigPath, "utf8");
  const parsedConfig = parseJson<Record<string, unknown>>(rawConfig, {});
  const phonemeType =
    typeof parsedConfig.phoneme_type === "string"
      ? parsedConfig.phoneme_type.trim().toLowerCase()
      : "";

  if (phonemeType && phonemeType !== "espeak") {
    throw new Error(
      `当前内置 Piper 运行时只支持 phoneme_type=espeak 的语音包。你这个语音包是 ${phonemeType}，暂不支持。`,
    );
  }
};

const resolveBaseSynthesisRequest = (
  provider: TtsProviderConfigRecord,
): ResolvedBaseSynthesisRequest => {
  if (provider.providerId === WINDOWS_PROVIDER_ID || provider.providerId === MAC_PROVIDER_ID) {
    const defaultVoice =
      typeof provider.config.defaultVoice === "string"
        ? provider.config.defaultVoice.trim()
        : "";
    const rate =
      typeof provider.config.rate === "number" ? provider.config.rate : 0;
    const volume =
      typeof provider.config.volume === "number" ? provider.config.volume : 100;

    return {
      voice: defaultVoice || null,
      rate: clampNumber(Math.round(rate), -10, 10),
      volume: clampNumber(Math.round(volume), 0, 100),
    };
  }

  const speaker =
    typeof provider.config.speaker === "string" ? provider.config.speaker.trim() : "";

  return {
    voice: speaker || null,
    rate: 0,
    volume: 100,
  };
};

const resolveBundledPiperExecutablePath = async () => {
  const relativePath = path.join("speech", "piper", "piper.exe");
  const override = process.env.UIC_TTS_PIPER_EXECUTABLE?.trim();
  if (override) {
    await fs.access(override);
    return override;
  }
  // The packaged backend runs under resources/node-runtime/node.exe.
  const nodeDir = path.dirname(process.execPath);
  if (path.basename(nodeDir) === "node-runtime") {
    const bundled = path.resolve(nodeDir, "..", relativePath);
    await fs.access(bundled);
    return bundled;
  }
  const candidates = [
    resolveWorkspacePath(".artifacts", relativePath),
    ...listManagedPiperExecutables(),
  ];

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Keep scanning known managed runtime locations.
    }
  }

  throw new Error(
    "Bundled Piper runtime was not found. Check the Windows Piper installation.",
  );
};

const exec = promisify(execFile);

async function listMacVoices(): Promise<TtsVoiceSummary[]> {
  const { stdout } = await exec("/usr/bin/say", ["-v", "?"]);
  const voices: TtsVoiceSummary[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const comment = line.indexOf("#");
    if (comment < 0) continue;
    const header = line.slice(0, comment).trimEnd();
    const locale = header.split(/\s+/).at(-1);
    if (!locale || !/^[a-zA-Z]{2,3}[_-]\S+$/.test(locale)) continue;
    const id = header.slice(0, -locale.length).trimEnd();
    if (id) voices.push({ id, label: id + " · " + locale, providerId: MAC_PROVIDER_ID });
  }
  return voices;
}

async function synthesizeWithMacVoice(outputPath: string, request: LocalSpeechRequest, signal?: AbortSignal) {
  const rate = 180 + clampNumber(Math.round(request.rate ?? 0), -10, 10) * 10;
  const args = ["-o", outputPath, "--file-format=WAVE", "--data-format=LEI16@22050", "-r", String(rate)];
  if (request.voice) {
    const voices = await listMacVoices();
    if (!voices.some(v => v.id === request.voice)) throw new Error("此 Mac 未安装所选音色，请重新选择。");
    args.push("-v", request.voice);
  }
  await runProcess("/usr/bin/say", args, { stdinText: request.text, signal });
}

const formatWindowsVoiceLanguage = (culture: string) => {
  const normalized = culture.trim().toLowerCase();
  if (!normalized) {
    return "未知语言";
  }
  if (normalized.startsWith("zh")) {
    return "中文";
  }
  if (normalized.startsWith("en")) {
    return "English";
  }
  return culture;
};

const listWindowsVoices = async (): Promise<TtsVoiceSummary[]> => {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
    "$voices = $synth.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo } | ForEach-Object { [PSCustomObject]@{ id = $_.Name; label = $_.Name; culture = $_.Culture.Name } }",
    "$synth.Dispose()",
    "$voices | ConvertTo-Json -Compress",
  ].join("; ");

  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-Command", script], { windowsHide: true });
  const json = stdout.trim() || "[]";
  const raw = parseJson<
    Array<{ id: string; label: string; culture?: string }> | { id: string; label: string; culture?: string }
  >(
    json,
    [],
  );
  const items = Array.isArray(raw) ? raw : [raw];
  return items
    .filter((item) => item?.id)
    .map((item) => ({
      id: item.id,
      label: `${formatWindowsVoiceLanguage(item.culture ?? "")} · ${item.label || item.id}${
        item.culture ? ` (${item.culture})` : ""
      }`,
      providerId: WINDOWS_PROVIDER_ID,
    }));
};

const synthesizeWithWindowsVoice = async (
  outputPath: string,
  request: LocalSpeechRequest,
  signal?: AbortSignal,
) => {
  const textBase64 = Buffer.from(request.text, "utf8").toString("base64");
  const rate = clampNumber(Math.round(request.rate ?? 0), -10, 10);
  const volume = clampNumber(Math.round(request.volume ?? 100), 0, 100);
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:UIC_TTS_TEXT_B64))",
    "$voice = $env:UIC_TTS_VOICE",
    "$output = $env:UIC_TTS_OUTPUT",
    "$rate = [int]$env:UIC_TTS_RATE",
    "$volume = [int]$env:UIC_TTS_VOLUME",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "if ($voice) { $synth.SelectVoice($voice) }",
    "$synth.Rate = $rate",
    "$synth.Volume = $volume",
    "$synth.SetOutputToWaveFile($output)",
    "$synth.Speak($text)",
    "$synth.Dispose()",
  ].join("; ");

  await runProcess("powershell.exe", ["-NoProfile", "-Command", script], {
    signal,
    env: {
      UIC_TTS_TEXT_B64: textBase64,
      UIC_TTS_VOICE: request.voice ?? "",
      UIC_TTS_OUTPUT: outputPath,
      UIC_TTS_RATE: String(rate),
      UIC_TTS_VOLUME: String(volume),
    },
  });
};

const synthesizeWithPiper = async (
  outputPath: string,
  request: LocalSpeechRequest,
  config: TtsProviderConfigRecord,
  signal?: AbortSignal,
) => {
  const modelPath =
    typeof config.config.modelPath === "string" ? config.config.modelPath.trim() : "";

  if (!modelPath) {
    throw new Error("Piper modelPath is required.");
  }

  const executablePath = await resolveBundledPiperExecutablePath();

  await fs.access(executablePath);
  await fs.access(modelPath);

  const args = ["--model", modelPath, "--output_file", outputPath];
  if (typeof request.voice === "string" && request.voice.trim()) {
    args.push("--speaker", request.voice.trim());
  }

  if (typeof config.config.lengthScale === "number") {
    args.push("--length_scale", String(config.config.lengthScale));
  }
  if (typeof config.config.noiseScale === "number") {
    args.push("--noise_scale", String(config.config.noiseScale));
  }
  if (typeof config.config.noiseWScale === "number") {
    args.push("--noise_w", String(config.config.noiseWScale));
  }

  try {
    await runProcess(executablePath, args, {
      signal,
      stdinText: request.text,
      cwd: path.dirname(executablePath),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Piper synthesis failed";
    if (message.includes("is not a single codepoint")) {
      throw new Error(
        "当前 Piper 语音包不支持这段文本里的英文或拼音片段。请改成纯中文文本后再试。",
      );
    }
    throw error;
  }
};

const synthesizeWithApiProviderVoice = async (
  outputPath: string,
  text: string,
  providerConfig: TtsProviderConfigRecord,
  configured: ReturnType<typeof speechSettings.credentials>,
  signal?: AbortSignal,
) => {

  const { voice, responseFormat, speed } = getApiProviderVoiceConfig(providerConfig.config);

  if (!voice) {
    throw new Error("API 服务商音色未配置。请在「设置 → 语音」填写音色。");
  }

  const endpoint = buildOpenAiCompatibleSpeechUrl(configured.baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const body: Record<string, unknown> = {
    model: configured.modelId,
    input: text,
    voice,
    response_format: responseFormat,
    speed,
  };

  if (configured.apiKey) {
    headers.Authorization = `Bearer ${configured.apiKey}`;
  }

  const response = await fetch(endpoint, {
    signal,
    redirect: "error",
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const contentType = response.headers.get("content-type") || "";
    let detail = "";
    if (contentType.includes("application/json")) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: { message?: string } | string; message?: string }
        | null;
      detail =
        typeof payload?.error === "string"
          ? payload.error
          : payload?.error?.message || payload?.message || "";
    }
    if (!detail) {
      detail = (await response.text().catch(() => "")).trim();
    }
    throw new Error(
      "语音服务 HTTP " + response.status + (detail ? " · " + detail : ""),
    );
  }

  const audioBytes = Buffer.from(await response.arrayBuffer());
  const contentType = (response.headers.get("content-type") || "").trim().toLowerCase();

  const resolvedMimeType = getSpeechResponseMimeType(responseFormat, contentType);
  if (!audioBytes.length) {
    throw new Error("API 服务商语音合成返回了空响应，未生成可播放音频。");
  }

  if (!resolvedMimeType.startsWith("audio/")) {
    const textPayload = audioBytes.toString("utf-8").trim();
    const parsedPayload = tryParseJsonObject(textPayload);
    const code =
      typeof parsedPayload?.code === "number" || typeof parsedPayload?.code === "string"
        ? String(parsedPayload.code)
        : "";
    const message =
      typeof parsedPayload?.message === "string" && parsedPayload.message.trim()
        ? parsedPayload.message.trim()
        : textPayload;

    throw new Error(
      message ||
        (code
          ? `API 服务商语音合成返回了非音频响应，错误码 ${code}。`
          : "API 服务商语音合成返回了非音频响应。"),
    );
  }

  await fs.writeFile(outputPath, audioBytes);

  return {
    voice,
    responseFormat,
    speed,
    mimeType: resolvedMimeType,
  };
};

async function renderSpeech(
  outputPath: string, text: string, provider: TtsProviderConfigRecord,
  draft?: SpeechUpdate, signal?: AbortSignal,
) {
  if (provider.providerId === API_PROVIDER_ID) {
    const credentials = draft ? speechSettings.previewCredentials(draft) : speechSettings.credentials();
    const result = await synthesizeWithApiProviderVoice(outputPath, text, provider, credentials, signal);
    return result.mimeType;
  }
  const { voice, rate, volume } = resolveBaseSynthesisRequest(provider);
  const local = { text, voice: voice ?? undefined, rate, volume };
  switch (provider.providerId) {
    case WINDOWS_PROVIDER_ID:
      await synthesizeWithWindowsVoice(outputPath, local, signal);
      break;
    case MAC_PROVIDER_ID:
      await synthesizeWithMacVoice(outputPath, local, signal);
      break;
    case PIPER_PROVIDER_ID:
      validatePiperModelConfig(provider.config);
      await synthesizeWithPiper(outputPath, local, provider, signal);
      break;
    default:
      throw new Error("请选择可用的朗读引擎。");
  }
  if ((await fs.stat(outputPath)).size === 0) throw new Error("本机语音服务未生成音频。");
  return "audio/wav";
}

export const createTtsService = (options?: { artifactRoot?: string }) => {
  const artifactRoot =
    options?.artifactRoot ??
    resolveWorkspacePath(".artifacts", "tts", "outputs");

  return {
    getOverview() {
      return speechSettings.overview();
    },

    updateProvider(providerId: TtsProviderId, input: SpeechUpdate) {
      if (providerId === PIPER_PROVIDER_ID) validatePiperModelConfig(input.config);
      return speechSettings.save(providerId, input);
    },

    async preview(providerId: TtsProviderId, draft: SpeechUpdate, signal: AbortSignal) {
      const provider = ttsProviderConfigsRepository.getByProviderId(providerId);
      if (!provider) throw new Error("请选择可用的朗读引擎。");
      await ensureDir(artifactRoot);
      const temp = await fs.mkdtemp(path.join(artifactRoot, "preview-"));
      try {
        const file = path.join(temp, "sample.wav");
        const text = "你好，欢迎使用语音朗读。Hello, welcome to Mira.";
        const mimeType = await renderSpeech(file, text, { ...provider, config: draft.config }, draft, signal);
        return { mimeType, audio: await fs.readFile(file, "base64") };
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
    },

    async listVoices(providerId: TtsProviderId) {
      if (providerId === MAC_PROVIDER_ID) return listMacVoices();
      if (providerId === WINDOWS_PROVIDER_ID) return listWindowsVoices();
      return [];
    },

    async synthesize(input: { text: string }) {
      await ensureDir(artifactRoot);
      const providerId = speechSettings.selected();
      if (!providerId) throw new Error("请在设置 → 语音中重新选择朗读引擎。");
      const text = input.text.trim();
      if (!text) {
        throw new Error("Synthesis text is required.");
      }

      const provider = ttsProviderConfigsRepository.getByProviderId(providerId);
      if (!provider || !provider.enabled) {
        throw new Error(`TTS provider is unavailable: ${providerId}`);
      }

      const isApiProvider = providerId === API_PROVIDER_ID;
      const resolvedRequest = isApiProvider
        ? null
        : resolveBaseSynthesisRequest(provider);
      const apiConfig = isApiProvider ? getApiProviderVoiceConfig(provider.config) : null;

      const job = ttsSynthesisJobsRepository.create({
        providerId,
        status: "queued",
        text,
        voice: isApiProvider ? apiConfig?.voice || null : resolvedRequest?.voice || null,
        requestConfig: {
          ...(isApiProvider
            ? {
                voice: apiConfig?.voice || "",
                responseFormat: apiConfig?.responseFormat || "mp3",
                speed: apiConfig?.speed ?? 1,
              }
            : {
                rate: resolvedRequest?.rate ?? 0,
                volume: resolvedRequest?.volume ?? 100,
              }),
        },
      });

      const outputExtension = isApiProvider ? `.${apiConfig?.responseFormat || "mp3"}` : ".wav";
      const outputPath = path.join(artifactRoot, `${job.id}${outputExtension}`);
      ttsSynthesisJobsRepository.markRunning(job.id, outputPath);

      try {
        const mimeType = await renderSpeech(outputPath, text, provider);

        const completed = ttsSynthesisJobsRepository.markSucceeded(job.id, { outputPath, mimeType });
        if (!completed) {
          throw new Error(`TTS job was not found after synthesis: ${job.id}`);
        }
        return completed;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown TTS synthesis error";
        const failed = ttsSynthesisJobsRepository.markFailed(job.id, message);
        if (failed) {
          return failed;
        }
        throw error;
      }
    },
  };
};
