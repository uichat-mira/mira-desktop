import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import iconv from "iconv-lite";
import { lookup as lookupMimeType } from "mime-types";
import { HARNESS_LLM_MAX_STRING_CHARS } from "@/harness/llm-content";
import { createArtifact } from "../core/artifacts.js";
import type {
  ToolArtifact,
  ToolContentBlock,
  ToolExecutionEnvironment,
  ToolInvocationEventInput,
} from "../core/definitions.js";
import { mcpBadRequest, mcpInternalError } from "../core/errors.js";
import { resolveWorkspaceFilePath } from "../workspace.js";
import { fitReadPage, readVersion, type ReadPosition } from "./text-page.js";
import { buildContinuation, parseBoundedLimit, parseOffset } from "./paging.js";

export const DEFAULT_GENERIC_READ_LIMIT = 400;
export const MAX_GENERIC_READ_LIMIT = 2_000;
export const MAX_GENERIC_IMAGE_BYTES = 20 * 1024 * 1024;

const OFFICE_FORMATS = new Map<string, "docx" | "xlsx" | "pptx" | "pdf">([
  [".docx", "docx"],
  [".xlsx", "xlsx"],
  [".pptx", "pptx"],
  [".pdf", "pdf"],
]);

const resolveImageMimeType = (targetPath: string) => {
  const extension = path.extname(targetPath).toLowerCase();
  if (extension === ".svg") {
    return undefined;
  }
  const mimeType = lookupMimeType(targetPath);
  return typeof mimeType === "string" && mimeType.startsWith("image/")
    ? mimeType
    : undefined;
};

const CODE_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".py",
  ".java",
  ".kt",
  ".go",
  ".rs",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".bat",
  ".cmd",
  ".sql",
]);

export type GenericReadTextResult = {
  type: "read";
  path: string;
  offset: number;
  limit: number;
  returnedCount: number;
  totalLines?: number;
  startLine: number;
  endLine: number;
  hasMore: boolean;
  truncated: boolean;
  nextOffset?: number;
  source: {
    kind: "text";
    mimeType: string;
    text: string;
    metadata: {
      encoding: "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "gb18030";
      sizeBytes: number;
    };
  };
};

export type GenericReadImageResult = {
  type: "read";
  path: string;
  mediaType: "image";
  mimeType: string;
  sizeBytes: number;
};

export type GenericReadUnsupportedResult = {
  type: "unsupported";
  path: string;
  reason:
    | "office_owned"
    | "binary"
    | "unknown_encoding"
    | "file_too_large";
  fileType?: string;
  mimeType?: string;
  suggestedConnector?: "builtin~wenshu";
  sizeBytes?: number;
  maxBytes?: number;
};

export type GenericReadResult =
  | GenericReadTextResult
  | GenericReadImageResult
  | GenericReadUnsupportedResult;

type GenericReadExecutionResult = {
  contents: GenericReadResult;
  content?: ToolContentBlock[];
  artifacts: ToolArtifact[];
};

type GenericReadExecutionContext = {
  args: Record<string, unknown>;
  approvedOutside?: boolean;
  modelPage?: ReadPosition;
  environment?: ToolExecutionEnvironment;
  pushEvent?: (event: ToolInvocationEventInput) => void;
};

type DetectedTextEncoding =
  | {
      kind: "text";
      encoding: GenericReadTextResult["source"]["metadata"]["encoding"];
      iconvEncoding: string;
      bomBytes: number;
    }
  | { kind: "binary" }
  | { kind: "unknown_encoding" };


const assertHarnessEnvironment = (
  environment?: ToolExecutionEnvironment,
): ToolExecutionEnvironment => {
  if (!environment || environment.source !== "harness") {
    throw mcpInternalError("Read execution requires a harness environment snapshot");
  }
  return environment;
};

export const sliceGenericText = (
  text: string,
  input: { offset?: unknown; limit?: unknown } = {},
) => {
  const offset = parseOffset(input.offset);
  const limit = parseBoundedLimit(input.limit, {
    defaultValue: DEFAULT_GENERIC_READ_LIMIT,
    maxValue: MAX_GENERIC_READ_LIMIT,
  });
  const lines = text.split(/\r?\n/);
  const selected = lines.slice(offset, offset + limit);
  const continuation = buildContinuation({
    offset,
    returnedCount: selected.length,
    totalCount: lines.length,
  });
  const startLine = selected.length > 0 ? offset + 1 : Math.min(offset + 1, lines.length + 1);
  const endLine = selected.length > 0 ? offset + selected.length : Math.min(offset, lines.length);

  return {
    text: selected.join("\n"),
    limit,
    totalLines: lines.length,
    startLine,
    endLine,
    ...continuation,
  };
};

const isLikelyBinary = (buffer: Buffer) => {
  if (buffer.length === 0) return false;

  let controlBytes = 0;
  for (const byte of buffer) {
    if (byte === 0) return true;
    const commonWhitespace = byte === 9 || byte === 10 || byte === 13;
    if (!commonWhitespace && (byte < 32 || byte === 127)) {
      controlBytes += 1;
    }
  }
  return controlBytes / buffer.length > 0.1;
};

const READ_ENCODING_PROBE_BYTES = 64 * 1024;

const readEncodingProbe = (targetPath: string, sizeBytes: number) => {
  const handle = fs.openSync(targetPath, "r");
  try {
    const buffer = Buffer.alloc(READ_ENCODING_PROBE_BYTES);
    const bytesRead = fs.readSync(
      handle,
      buffer,
      0,
      READ_ENCODING_PROBE_BYTES,
      0,
    );
    return {
      buffer: buffer.subarray(0, bytesRead),
      complete: sizeBytes <= READ_ENCODING_PROBE_BYTES,
    };
  } finally {
    fs.closeSync(handle);
  }
};

const detectTextEncoding = (probe: {
  buffer: Buffer;
  complete: boolean;
}): DetectedTextEncoding => {
  const { buffer, complete } = probe;
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf
  ) {
    return {
      kind: "text",
      encoding: "utf-8-bom",
      iconvEncoding: "utf8",
      bomBytes: 3,
    };
  }

  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return {
      kind: "text",
      encoding: "utf-16le",
      iconvEncoding: "utf16-le",
      bomBytes: 2,
    };
  }

  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return {
      kind: "text",
      encoding: "utf-16be",
      iconvEncoding: "utf16-be",
      bomBytes: 2,
    };
  }

  if (isLikelyBinary(buffer)) {
    return { kind: "binary" };
  }

  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer, {
      stream: !complete,
    });
    return {
      kind: "text",
      encoding: "utf-8",
      iconvEncoding: "utf8",
      bomBytes: 0,
    };
  } catch {
    const decoded = iconv.decode(buffer, "gb18030");
    if (iconv.encode(decoded, "gb18030").equals(buffer)) {
      return {
        kind: "text",
        encoding: "gb18030",
        iconvEncoding: "gb18030",
        bomBytes: 0,
      };
    }
    return { kind: "unknown_encoding" };
  }
};

const fileVersion = (targetPath: string, stat: fs.Stats) =>
  readVersion(JSON.stringify([targetPath, stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs]));

const readTextWindow = async (
  targetPath: string,
  input: { offset?: unknown; limit?: unknown; pageChars?: number },
) => {
  const offset = parseOffset(input.offset);
  const limit = parseBoundedLimit(input.limit, {
    defaultValue: DEFAULT_GENERIC_READ_LIMIT,
    maxValue: MAX_GENERIC_READ_LIMIT,
  });
  const sizeBytes = fs.statSync(targetPath).size;
  const detected = detectTextEncoding(readEncodingProbe(targetPath, sizeBytes));
  if (detected.kind === "binary") {
    return { kind: "binary" } as const;
  }
  if (detected.kind === "unknown_encoding") {
    return { kind: "unknown_encoding" } as const;
  }

  const source = fs.createReadStream(targetPath, {
    start: detected.bomBytes,
  });
  const decoder = iconv.decodeStream(detected.iconvEncoding);
  source.pipe(decoder);
  const lines = readline.createInterface({
    input: decoder,
    crlfDelay: Infinity,
  });

  const selected: string[] = [];
  let lineIndex = 0;
  let selectedChars = 0;
  let hasMore = false;
  try {
    for await (const line of lines) {
      if (lineIndex < offset) {
        lineIndex += 1;
        continue;
      }
      if (selected.length >= limit || (input.pageChars !== undefined && selectedChars >= input.pageChars)) {
        hasMore = true;
        break;
      }
      selected.push(line);
      selectedChars += line.length + 1;
      lineIndex += 1;
    }
  } finally {
    lines.close();
    source.destroy();
    decoder.end();
  }

  const returnedCount = selected.length;
  const startLine =
    returnedCount > 0 ? offset + 1 : Math.min(offset + 1, lineIndex + 1);
  const endLine =
    returnedCount > 0 ? offset + returnedCount : Math.min(offset, lineIndex);
  const reachedEof = !hasMore;
  const continuation = buildContinuation({
    offset,
    returnedCount,
    hasMore,
  });

  return {
    kind: "text" as const,
    text: selected.join("\n"),
    encoding: detected.encoding,
    sizeBytes,
    offset,
    limit,
    returnedCount,
    startLine,
    endLine,
    hasMore: continuation.hasMore,
    truncated: continuation.truncated,
    ...(continuation.nextOffset === undefined
      ? {}
      : { nextOffset: continuation.nextOffset }),
    ...(reachedEof ? { totalLines: lineIndex } : {}),
  };
};

const mimeTypeForText = (extension: string) => {
  if (extension === ".md" || extension === ".markdown") return "text/markdown";
  if (extension === ".json" || extension === ".jsonl") return "application/json";
  if (extension === ".html" || extension === ".htm") return "text/html";
  if (extension === ".css") return "text/css";
  if (extension === ".csv") return "text/csv";
  if (extension === ".xml") return "application/xml";
  if (extension === ".svg") return "image/svg+xml";
  return "text/plain";
};

const artifactKindForText = (
  extension: string,
): "text" | "markdown" | "code" => {
  if (extension === ".md" || extension === ".markdown") return "markdown";
  return CODE_EXTENSIONS.has(extension) ? "code" : "text";
};

export const executeGenericRead = async ({
  args,
  approvedOutside,
  modelPage,
  environment,
  pushEvent,
}: GenericReadExecutionContext): Promise<GenericReadExecutionResult> => {
  assertHarnessEnvironment(environment);

  const inputPath = args.path;
  if (typeof inputPath !== "string" || !inputPath.trim()) {
    throw mcpBadRequest("path is required");
  }

  const targetPath = resolveWorkspaceFilePath(inputPath, approvedOutside);
  const stat = fs.statSync(targetPath);

  const version = modelPage && fileVersion(targetPath, stat);
  if (modelPage?.version && modelPage.version !== version)
    throw mcpBadRequest("Read source version changed. Start again without cursor.");

  const extension = path.extname(targetPath).toLowerCase();
  const officeFormat = OFFICE_FORMATS.get(extension);
  if (officeFormat) {
    pushEvent?.({
      type: "invocation:progress",
      message: `Generic read routing: ${officeFormat} requires the authorized WenShu MCP connector`,
    });
    return {
      contents: {
        type: "unsupported",
        path: inputPath,
        reason: "office_owned",
        fileType: officeFormat,
        suggestedConnector: "builtin~wenshu",
      },
      artifacts: [],
    };
  }

  const imageMimeType = resolveImageMimeType(targetPath);
  if (imageMimeType) {
    if (stat.size > MAX_GENERIC_IMAGE_BYTES) {
      return {
        contents: {
          type: "unsupported",
          path: inputPath,
          reason: "file_too_large",
          fileType: extension.slice(1),
          mimeType: imageMimeType,
          sizeBytes: stat.size,
          maxBytes: MAX_GENERIC_IMAGE_BYTES,
        },
        artifacts: [],
      };
    }

    const data = (await fs.promises.readFile(targetPath)).toString("base64");
    pushEvent?.({
      type: "invocation:progress",
      message: `Generic read plan: image-inline-data (${imageMimeType})`,
    });
    return {
      contents: {
        type: "read",
        path: inputPath,
        mediaType: "image",
        mimeType: imageMimeType,
        sizeBytes: stat.size,
      },
      content: [
        {
          type: "text",
          text: `Read image file: ${inputPath}`,
        },
        {
          type: "image",
          data,
          mimeType: imageMimeType,
          filename: path.basename(targetPath),
        },
      ],
      artifacts: [],
    };
  }

  const sliced = await readTextWindow(targetPath, {
    offset: args.offset,
    limit: args.limit,
    ...(modelPage && { pageChars: HARNESS_LLM_MAX_STRING_CHARS + modelPage.column }),
  });
  if (sliced.kind === "binary") {
    pushEvent?.({
      type: "invocation:progress",
      message: "Generic read outcome: binary content is not decoded as text",
    });
    return {
      contents: {
        type: "unsupported",
        path: inputPath,
        reason: "binary",
        fileType: extension ? extension.slice(1) : undefined,
      },
      artifacts: [],
    };
  }
  if (sliced.kind === "unknown_encoding") {
    pushEvent?.({
      type: "invocation:progress",
      message: "Generic read outcome: text encoding could not be identified safely",
    });
    return {
      contents: {
        type: "unsupported",
        path: inputPath,
        reason: "unknown_encoding",
        fileType: extension ? extension.slice(1) : undefined,
      },
      artifacts: [],
    };
  }

  const mimeType = mimeTypeForText(extension);
  const window: GenericReadTextResult = {
    type: "read",
    path: inputPath,
    offset: sliced.offset,
    limit: sliced.limit,
    returnedCount: sliced.returnedCount,
    ...(sliced.totalLines === undefined ? {} : { totalLines: sliced.totalLines }),
    startLine: sliced.startLine,
    endLine: sliced.endLine,
    hasMore: sliced.hasMore,
    truncated: sliced.truncated,
    ...(sliced.nextOffset === undefined ? {} : { nextOffset: sliced.nextOffset }),
    source: {
      kind: "text",
      mimeType,
      text: sliced.text,
      metadata: {
        encoding: sliced.encoding,
        sizeBytes: sliced.sizeBytes,
      },
    },
  };

  if (version && fileVersion(targetPath, fs.statSync(targetPath)) !== version)
    throw mcpBadRequest("Read source version changed during reading. Retry without cursor.");
  const contents = modelPage && version ? fitReadPage(window, modelPage, version) : window;
  const { source, ...range } = contents;

  pushEvent?.({
    type: "invocation:progress",
    message: `Generic read plan: streamed-line-window (${sliced.encoding})`,
  });

  return {
    contents,
    artifacts: [
      createArtifact({
        kind: artifactKindForText(extension),
        title: `Read ${inputPath}`,
        mimeType,
        data: source.text,
        metadata: { ...range, encoding: sliced.encoding, sizeBytes: sliced.sizeBytes },
      }),
    ],
  };
};
