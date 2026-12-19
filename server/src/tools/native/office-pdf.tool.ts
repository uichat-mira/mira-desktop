import fs from "node:fs";
import { resolveOfficeOutputPath } from "./office-output-path.js";
import path from "node:path";
import type { ToolImplementation } from "../core/definitions.js";
import { mcpBadRequest } from "../core/errors.js";
import {
  getWorkspaceRoot,
  resolveWorkspaceFilePath,
  resolveWorkspaceWritePath,
} from "../workspace.js";
import { executePdfSkillRuntime } from "@/microapps/office-suite/skill-runtime.js";
import { withWenshuTempDir } from "@/microapps/office-suite/python-runtime.js";
import { ensureParentDir } from "../workspace.js";

const PDF_MIME = "application/pdf";

const requireString = (value: unknown, field: string) => {
  if (typeof value !== "string" || !value.trim()) {
    throw mcpBadRequest(`${field} is required`);
  }
  return value.trim();
};

const optionalString = (value: unknown) =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

const requireObject = (value: unknown, field: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw mcpBadRequest(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
};

const ensureExtension = (value: string, extension: string, field: string) => {
  if (!value.toLowerCase().endsWith(extension)) {
    throw mcpBadRequest(`${field} must end with ${extension}`);
  }
};

const defaultOutputPath = (inputPath: string, suffix: string) => {
  const extension = path.extname(inputPath);
  const base = extension ? inputPath.slice(0, -extension.length) : inputPath;
  return `${base}-${suffix}.pdf`;
};

const resolveInputPdf = (value: unknown, field = "inputPath") => {
  const inputPath = requireString(value, field);
  ensureExtension(inputPath, ".pdf", field);
  const resolved = resolveWorkspaceFilePath(inputPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw mcpBadRequest(`${field} does not exist: ${inputPath}`);
  }
  return { inputPath, resolved };
};

const assertDistinctPdfOutput = (input: string, output: string) => {
  if (path.resolve(input) === path.resolve(output)) {
    throw mcpBadRequest("outputPath must not overwrite the source PDF");
  }
  if (fs.existsSync(output)) {
    const source = fs.statSync(input);
    const target = fs.statSync(output);
    if (source.dev === target.dev && source.ino === target.ino) {
      throw mcpBadRequest("outputPath must not overwrite the source PDF");
    }
  }
};

const resolveOutputPdf = (value: string) => {
  ensureExtension(value, ".pdf", "outputPath");
  return resolveWorkspaceWritePath(value);
};

const preparePdfCreateSpec = (value: Record<string, unknown>) => {
  const spec = structuredClone(value);
  if (typeof spec.title !== "string" || !spec.title.trim() ||
      !Array.isArray(spec.blocks) || spec.blocks.length === 0) {
    throw mcpBadRequest("PDF create requires title and non-empty body blocks");
  }
  // ReportLab Paragraph supports resource-loading tags. Structured image
  // blocks are the only allowed asset input on this tool surface.
  const check = (v: unknown): void => {
    if (typeof v === "string" && /<\s*[!/?a-z]/i.test(v)) {
      throw mcpBadRequest("Inline PDF markup is not supported; use structured blocks and workspace image paths.");
    }
    if (Array.isArray(v)) v.forEach(check);
    else if (v && typeof v === "object") Object.values(v).forEach(check);
  };
  const supported = new Set(["paragraph", "heading1", "heading2", "heading3", "caption", "reference",
    "table", "image", "chart", "equation", "code", "spacer", "pageBreak"]);
  for (const block of spec.blocks) {
    if (!block || typeof block !== "object" || Array.isArray(block) ||
        !supported.has(String(block.type))) throw mcpBadRequest("Unsupported PDF block type.");
  }
  const { blocks: _blocks, ...documentFields } = spec;
  check(documentFields);
  for (const block of spec.blocks) {
    if (block.type === "code") {
      const { code: _code, text: _text, ...other } = block;
      check(other);
    } else check(block);
  }
  const blocks = Array.isArray(spec.blocks) ? spec.blocks : [];
  for (const blockValue of blocks) {
    if (!blockValue || typeof blockValue !== "object" || Array.isArray(blockValue)) {
      continue;
    }
    const block = blockValue as Record<string, unknown>;
    if (String(block.type ?? "").toLowerCase() !== "image") {
      continue;
    }
    const source = requireString(block.src, "spec.blocks[].src");
    const resolved = resolveWorkspaceFilePath(source);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw mcpBadRequest(`PDF image source does not exist: ${source}`);
    }
    block.src = resolved;
  }
  return spec;
};

const normalizePdfText = (value: string) => value.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
const verifyPdfBody = async (spec: Record<string, unknown>, file: string) => {
  const result = await executePdfSkillRuntime({ operation: "extract_text", inputPath: file }) as {
    pages?: Array<{ text?: string }>;
  };
  if (!result.pages?.length) throw mcpBadRequest("PDF verification returned no pages.");
  const actual = normalizePdfText(result.pages.map(page => page.text ?? "").join("\n"));
  const expected: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim()) expected.push(value);
    else if (Array.isArray(value)) value.forEach(add);
    else if (value && typeof value === "object" && "text" in value) add(value.text);
  };
  add(spec.title); add(spec.subtitle); add(spec.author);
  for (const item of spec.blocks as Record<string, unknown>[]) {
    if (["paragraph", "heading1", "heading2", "heading3", "caption", "reference"].includes(String(item.type))) add(item.text);
    if (item.type === "table") add(item.rows);
    add(item.caption);
  }
  const missing = expected.filter(text => !actual.includes(normalizePdfText(text)));
  if (missing.length) throw mcpBadRequest("PDF verification did not find requested content: " + missing.slice(0, 4).join(" | "));
};

const addPdfArtifact = (
  context: Parameters<ToolImplementation["execute"]>[0],
  outputPath: string,
  metadata: Record<string, unknown>,
) => {
  context.addArtifact({
    kind: "document",
    title: path.basename(outputPath),
    mimeType: PDF_MIME,
    metadata: { path: outputPath, ...metadata },
  });
};

export const officePdfTool: ToolImplementation = {
  definition: {
    id: "office_pdf",
    title: "Office PDF",
    description:
      "Task-level PDF capability used by the pdf Skill. Create professional PDFs with headings/TOC/tables/images/charts/equations/code/header/footer; convert Markdown; extract text/tables/images; inspect/fill forms; merge/split/rotate/crop pages; and get/set metadata.",
    domain: "edit",
    source: "internal",
    mode: "sync",
    inputSchema: {
      type: "object",
      required: ["operation"],
      properties: {
        operation: {
          type: "string",
          enum: [
            "create",
            "extract_text",
            "extract_tables",
            "extract_images",
            "form_info",
            "form_fill",
            "merge",
            "split",
            "rotate",
            "crop",
            "meta_get",
            "meta_set",
            "md2pdf",
          ],
        },
        inputPath: { type: "string", description: "Workspace-relative input path." },
        inputPaths: {
          type: "array",
          items: { type: "string" },
          description: "Workspace-relative PDF paths for merge.",
        },
        outputPath: {
          type: "string",
          description: "Workspace-relative output PDF path.",
        },
        outputDir: {
          type: "string",
          description: "Workspace-relative output directory for split/image extraction.",
        },
        spec: {
          type: "object",
          description:
            "Structured PDF creation specification. Local image block src values must be workspace-relative paths.",
        },
        data: { type: "object", description: "Form values or metadata key/value data." },
        pages: { type: "string", description: "1-based page selection such as 1,3-5." },
        degrees: { type: "integer" },
        box: {
          type: "array",
          items: { type: "number" },
          description: "Crop box [x0,y0,x1,y1] in PDF points.",
        },
      },
    },
    tags: ["office", "pdf", "document", "skill"],
    capabilities: {
      sideEffect: "local-write",
      requiresApproval: true,
      workspaceBound: true,
      workspaceBoundary: {
        argKeys: ["inputPath", "outputPath", "outputDir"],
      },
    },
  },
  execute: async (context) => {
    const operation = requireString(context.args.operation, "operation");
    const pages = optionalString(context.args.pages);

    if (operation === "create") {
      const outputPath = requireString(context.args.outputPath, "outputPath");
      const resolvedOutput = resolveOutputPdf(outputPath);
      resolveOfficeOutputPath(outputPath);
      const spec = preparePdfCreateSpec(requireObject(context.args.spec, "spec"));
      const result = await withWenshuTempDir("verified-pdf", async (tempDir) => {
        const staged = path.join(tempDir, "verified.pdf");
        const created = await executePdfSkillRuntime({ operation: "create", outputPath: staged, spec });
        await verifyPdfBody(spec, staged);
        if (context.signal.aborted) throw mcpBadRequest("PDF invocation was cancelled before publication.");
        resolveOfficeOutputPath(outputPath);
        ensureParentDir(resolvedOutput);
        fs.copyFileSync(staged, resolvedOutput);
        return { ...(created as Record<string, unknown>), output: outputPath };
      });
      addPdfArtifact(context, outputPath, { officeOperation: operation });
      return {
        structuredContent: { operation, outputPath, runtime: result },

      };
    }

    if (operation === "merge") {
      if (!Array.isArray(context.args.inputPaths) || context.args.inputPaths.length < 2) {
        throw mcpBadRequest("merge requires at least two inputPaths");
      }
      const inputPaths = context.args.inputPaths.map((value, index) =>
        resolveInputPdf(value, `inputPaths[${index}]`),
      );
      const outputPath = requireString(context.args.outputPath, "outputPath");
      const resolvedOutput = resolveOutputPdf(outputPath);
      for (const input of inputPaths) assertDistinctPdfOutput(input.resolved, resolvedOutput);
      resolveOfficeOutputPath(outputPath);
      const result = await executePdfSkillRuntime({
        operation: "merge",
        inputPaths: inputPaths.map((item) => item.resolved),
        outputPath: resolvedOutput,
      });
      addPdfArtifact(context, outputPath, {
        officeOperation: operation,
        sources: inputPaths.map((item) => item.inputPath),
      });
      return {
        structuredContent: {
          operation,
          inputPaths: inputPaths.map((item) => item.inputPath),
          outputPath,
          runtime: result,
        },

      };
    }

    if (operation === "md2pdf") {
      const inputPath = requireString(context.args.inputPath, "inputPath");
      const resolvedInput = resolveWorkspaceFilePath(inputPath);
      if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        throw mcpBadRequest(`inputPath does not exist: ${inputPath}`);
      }
      const outputPath = requireString(context.args.outputPath, "outputPath");
      const resolvedOutput = resolveOutputPdf(outputPath);
      assertDistinctPdfOutput(resolvedInput, resolvedOutput);
      resolveOfficeOutputPath(outputPath);
      const result = await executePdfSkillRuntime({
        operation: "md2pdf",
        workspaceRoot: getWorkspaceRoot(),
        inputPath: resolvedInput,
        outputPath: resolvedOutput,
      });
      addPdfArtifact(context, outputPath, {
        officeOperation: operation,
        sourcePath: inputPath,
      });
      return {
        structuredContent: { operation, inputPath, outputPath, runtime: result },

      };
    }

    const { inputPath, resolved } = resolveInputPdf(context.args.inputPath);

    if (["extract_text", "extract_tables", "form_info", "meta_get"].includes(operation)) {
      const result = await executePdfSkillRuntime({
        operation: operation as
          | "extract_text"
          | "extract_tables"
          | "form_info"
          | "meta_get",
        inputPath: resolved,
        pages,
      });
      return {
        structuredContent: { operation, inputPath, data: result },

      };
    }

    if (operation === "extract_images" || operation === "split") {
      const defaultDir = `${inputPath.slice(0, -4)}-${
        operation === "split" ? "split" : "images"
      }`;
      const outputDir = optionalString(context.args.outputDir) ?? defaultDir;
      const resolvedOutputDir = resolveOfficeOutputPath(outputDir);
      if (fs.existsSync(resolvedOutputDir) &&
          (!fs.statSync(resolvedOutputDir).isDirectory() || fs.readdirSync(resolvedOutputDir).length > 0)) {
        throw mcpBadRequest("outputDir must be a new or empty workspace directory");
      }
      fs.mkdirSync(resolvedOutputDir, { recursive: true });
      const result = await executePdfSkillRuntime({
        operation,
        inputPath: resolved,
        outputDir: resolvedOutputDir,
      });
      const outputFiles = fs.existsSync(resolvedOutputDir)
        ? fs.readdirSync(resolvedOutputDir).filter(Boolean)
        : [];
      for (const fileName of outputFiles.slice(0, 200)) {
        const relativePath = path.posix.join(outputDir.replace(/\\/g, "/"), fileName);
        context.addArtifact({
          kind: operation === "split" ? "document" : "image",
          title: fileName,
          ...(operation === "split" ? { mimeType: PDF_MIME } : {}),
          metadata: {
            path: relativePath,
            officeOperation: operation,
            sourcePath: inputPath,
          },
        });
      }
      return {
        structuredContent: {
          operation,
          inputPath,
          outputDir,
          files: outputFiles,
          runtime: result,
        },

      };
    }

    const outputPath =
      optionalString(context.args.outputPath) ??
      defaultOutputPath(inputPath, operation.replace(/_/g, "-"));
    const resolvedOutput = resolveOutputPdf(outputPath);
    assertDistinctPdfOutput(resolved, resolvedOutput);
    resolveOfficeOutputPath(outputPath);

    let result: unknown;
    if (operation === "form_fill") {
      result = await executePdfSkillRuntime({
        operation,
        inputPath: resolved,
        outputPath: resolvedOutput,
        data: requireObject(context.args.data, "data"),
      });
    } else if (operation === "rotate") {
      if (!Number.isInteger(context.args.degrees)) {
        throw mcpBadRequest("degrees must be an integer");
      }
      result = await executePdfSkillRuntime({
        operation,
        inputPath: resolved,
        outputPath: resolvedOutput,
        degrees: context.args.degrees as number,
        pages,
      });
    } else if (operation === "crop") {
      if (
        !Array.isArray(context.args.box) ||
        context.args.box.length !== 4 ||
        context.args.box.some(
          (value) => typeof value !== "number" || !Number.isFinite(value),
        )
      ) {
        throw mcpBadRequest("box must be [x0,y0,x1,y1]");
      }
      result = await executePdfSkillRuntime({
        operation,
        inputPath: resolved,
        outputPath: resolvedOutput,
        box: context.args.box as number[],
        pages,
      });
    } else if (operation === "meta_set") {
      result = await executePdfSkillRuntime({
        operation,
        inputPath: resolved,
        outputPath: resolvedOutput,
        data: requireObject(context.args.data, "data"),
      });
    } else {
      throw mcpBadRequest(`Unsupported office_pdf operation: ${operation}`);
    }

    addPdfArtifact(context, outputPath, {
      officeOperation: operation,
      sourcePath: inputPath,
    });
    return {
      structuredContent: { operation, inputPath, outputPath, runtime: result },

    };
  },
};
