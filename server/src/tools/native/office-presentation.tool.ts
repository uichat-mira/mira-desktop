import fs from "node:fs";
import path from "node:path";
import type { ToolImplementation } from "../core/definitions.js";
import { mcpBadRequest } from "../core/errors.js";
import { resolveWorkspaceFilePath, ensureParentDir } from "../workspace.js";
import { resolveOfficeOutputPath } from "./office-output-path.js";
import { withWenshuTempDir } from "@/microapps/office-suite/python-runtime.js";
import { executePresentationSkillRuntime } from "@/microapps/office-suite/skill-runtime.js";

const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const requireString = (value: unknown, field: string) => {
  if (typeof value !== "string" || !value.trim()) throw mcpBadRequest(`${field} is required`);
  return value.trim();
};

const requireSpec = (value: unknown, field = "spec") => {
  if (!isRecord(value)) throw mcpBadRequest(`${field} must be an object`);
  return value;
};

const summarize = (value: unknown) => {
  try {
    return JSON.stringify(value).slice(0, 4000);
  } catch {
    return String(value).slice(0, 4000);
  }
};

const resolveAssetPath = (value: string) => {
  if (value.startsWith("data:")) {
    throw mcpBadRequest("Presentation data URI assets are not supported; use a workspace file");
  }
  const resolved = resolveWorkspaceFilePath(value);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw mcpBadRequest(`Presentation asset does not exist: ${value}`);
  }
  return resolved;
};

const resolveProjectAssets = (value: unknown): void => {
  if (Array.isArray(value)) {value.forEach(resolveProjectAssets);return;}
  if (!isRecord(value)) return;
  if ("src" in value) value.src=resolveAssetPath(requireString(value.src,"PPTD src"));
  for (const [key, item] of Object.entries(value)) if (key !== "src") resolveProjectAssets(item);
};

const preparePresentationSpec = (value: JsonRecord) => {
  const spec = structuredClone(value);
  if (!isRecord(spec.entry)) {
    throw mcpBadRequest("spec.entry must be the native Kimi PPTD root object");
  }
  if (!isRecord(spec.pageFiles)) {
    throw mcpBadRequest("spec.pageFiles must map relative .page paths to page objects");
  }
  const pages = spec.entry.pages;
  if (!Array.isArray(pages) || pages.length === 0 || pages.some((item) => typeof item !== "string")) {
    throw mcpBadRequest("spec.entry.pages must be a non-empty array of relative .page paths");
  }
  const referenced = new Set<string>();
  for (const item of pages) {
    const pagePath = item as string;
    if (!pagePath.endsWith(".page") || pagePath.startsWith("/") || pagePath.split("/").some(part=>!part||part==="."||part==="..") || /[\\:\x00-\x1f]/.test(pagePath)) {
      throw mcpBadRequest(`Invalid PPTD page path: ${item}`);
    }
    if (referenced.has(pagePath)) throw mcpBadRequest(`Duplicate PPTD page path: ${pagePath}`);
    referenced.add(pagePath);
    const page = spec.pageFiles[pagePath];
    if (!isRecord(page)) throw mcpBadRequest(`spec.pageFiles is missing ${pagePath}`);

  }
  for (const pagePath of Object.keys(spec.pageFiles)) {
    if (!referenced.has(pagePath)) {
      throw mcpBadRequest(`spec.pageFiles contains an unreferenced page: ${pagePath}`);
    }
  }
  resolveProjectAssets(spec);
  return spec;
};

const assertNoBlockingValidationErrors = (validation: unknown, label = "Presentation") => {
  const record = isRecord(validation) ? validation : {};
  if (typeof record.errors !== "number") throw mcpBadRequest("Missing Kimi PPTD validation result");
  if (record.errors > 0) {
    throw mcpBadRequest(`${label} validation failed with ${record.errors} blocking issue(s)`);
  }
};

const createOne = async (input: { outputPath: string; spec: JsonRecord; signal: AbortSignal }) => {
  if (!input.outputPath.toLowerCase().endsWith(".pptx")) {
    throw mcpBadRequest("outputPath must be a .pptx file");
  }
  const resolvedOutput = resolveOfficeOutputPath(input.outputPath);
  const preparedSpec = preparePresentationSpec(input.spec);
  const created: JsonRecord = await withWenshuTempDir("pptx-verified",async dir=>{
    const staged=path.join(dir,"verified.pptx");
    const result=await executePresentationSkillRuntime({operation:"create",outputPath:staged,spec:preparedSpec});
    if (input.signal.aborted) throw mcpBadRequest("Presentation cancelled before publication");
    assertNoBlockingValidationErrors(isRecord(result)?result.validation:undefined);
    resolveOfficeOutputPath(input.outputPath);
    ensureParentDir(resolvedOutput);
    fs.copyFileSync(staged,resolvedOutput);
    return {...(isRecord(result)?result:{}),output:input.outputPath};
  });
  const validation = isRecord(created) ? created.validation : undefined;
  return { outputPath: input.outputPath, validation, created };
};

const nativePptdSpecSchema = () => ({
  type: "object",
  required: ["entry", "pageFiles"],
  properties: {
    entry: {
      type: "object",
      required: ["pages"],
      description: "Native Kimi .pptd root: title, size, theme and relative .page references.",
      properties: {
        title: { type: "string" },
        size: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 },
        theme: { type: "object" },
        pages: { type: "array", minItems: 1, items: { type: "string" } },
      },
    },
    pageFiles: {
      type: "object",
      description:
        "Map each entry.pages path to its native Kimi .page object. Text elements must use content.text.",
    },
  },
});

export const officePresentationTool: ToolImplementation = {
  definition: {
    id: "office_presentation",
    title: "Office Presentation",
    description:
      "Task-level PPTX capability backed by Kimi's original multi-file PPTD checker/parser/renderer. Validate or create a native {entry,pageFiles} project, create a prepared batch, or explicitly inspect an existing PPTX for diagnostics.",
    domain: "edit",
    source: "internal",
    mode: "sync",
    inputSchema: {
      type: "object",
      required: ["operation"],
      properties: {
        operation: { type: "string", enum: ["create", "create_batch", "validate", "inspect"] },
        inputPath: { type: "string", description: "Workspace-relative .pptx path for inspect." },
        outputPath: { type: "string", description: "Workspace-relative .pptx output path for create." },
        spec: nativePptdSpecSchema(),
        presentations: {
          type: "array",
          description:
            "For create_batch: all native PPTD projects must be supplied before execution. Each item contains outputPath and spec.",
          items: {
            type: "object",
            required: ["outputPath", "spec"],
            properties: { outputPath: { type: "string" }, spec: nativePptdSpecSchema() },
          },
        },
      },
    },
    tags: ["office", "powerpoint", "ppt", "pptx", "slides", "presentation", "skill", "swarm"],
    capabilities: {
      sideEffect: "local-write",
      requiresApproval: true,
      workspaceBound: true,
      workspaceBoundary: { argKeys: ["inputPath", "outputPath"] },
    },
  },
  execute: async (context) => {
    const operation = requireString(context.args.operation, "operation");

    if (operation === "validate") {
      const spec = preparePresentationSpec(requireSpec(context.args.spec));
      const validation = await executePresentationSkillRuntime({ operation: "validate", spec });
      return {
        structuredContent: { operation, validation },

      };
    }

    if (operation === "inspect") {
      const inputPath = requireString(context.args.inputPath, "inputPath");
      if (!inputPath.toLowerCase().endsWith(".pptx")) throw mcpBadRequest("inputPath must be a .pptx file");
      const resolvedInput = resolveWorkspaceFilePath(inputPath);
      if (!fs.existsSync(resolvedInput) || !fs.statSync(resolvedInput).isFile()) {
        throw mcpBadRequest(`inputPath does not exist: ${inputPath}`);
      }
      const inspection = await executePresentationSkillRuntime({ operation: "inspect", inputPath: resolvedInput });
      return {
        structuredContent: { operation, inputPath, inspection },

      };
    }

    if (operation === "create_batch") {
      if (!Array.isArray(context.args.presentations) || context.args.presentations.length === 0) {
        throw mcpBadRequest("create_batch requires a non-empty presentations array");
      }
      const entries = context.args.presentations.map((value, index) => {
        if (!isRecord(value)) throw mcpBadRequest(`presentations[${index}] must be an object`);
        const outputPath = requireString(value.outputPath, `presentations[${index}].outputPath`);
        const spec = preparePresentationSpec(requireSpec(value.spec, `presentations[${index}].spec`));
        if(!outputPath.toLowerCase().endsWith(".pptx"))throw mcpBadRequest("Batch output must be .pptx");
        return { outputPath, spec, resolvedOutput:resolveOfficeOutputPath(outputPath) };
      });

      if(new Set(entries.map(e=>e.resolvedOutput.toLowerCase())).size!==entries.length)throw mcpBadRequest("Duplicate batch output path");
      const validations: Array<{ outputPath: string; validation: unknown }> = [];
      for (const entry of entries) {
        const validation = await executePresentationSkillRuntime({ operation: "validate", spec: entry.spec });
        assertNoBlockingValidationErrors(validation, entry.outputPath);
        validations.push({ outputPath: entry.outputPath, validation });
      }

      const outputs = await withWenshuTempDir("pptx-batch",async dir=>{
        const staged = [];
        for (const [index, entry] of entries.entries()) {
          if (context.signal.aborted) throw mcpBadRequest("Presentation batch cancelled");
          const stagedPath=path.join(dir,index+".pptx");
          const created=await executePresentationSkillRuntime({operation:"create",outputPath:stagedPath,spec:entry.spec});
          assertNoBlockingValidationErrors(isRecord(created)?created.validation:undefined,entry.outputPath);
          staged.push({entry,stagedPath,created});
        }
        if(context.signal.aborted)throw mcpBadRequest("Presentation batch cancelled");
        for(const item of staged)resolveOfficeOutputPath(item.entry.outputPath);
        return staged.map(({entry,stagedPath,created},index)=>{
          ensureParentDir(entry.resolvedOutput);
          fs.copyFileSync(stagedPath,entry.resolvedOutput);
          const validation=validations[index]!.validation;
          context.addArtifact({kind:"document",title:path.basename(entry.outputPath),mimeType:PPTX_MIME,
            metadata:{path:entry.outputPath,officeOperation:"create_batch",validation}});
          return {outputPath:entry.outputPath,validation,created:{...(isRecord(created)?created:{}),output:entry.outputPath}};
        });
      });

      return {
        structuredContent: { operation, count: outputs.length, outputs },

      };
    }

    if (operation !== "create") {
      throw mcpBadRequest(`Unsupported office_presentation operation: ${operation}`);
    }

    const outputPath = requireString(context.args.outputPath, "outputPath");
    const result = await createOne({ outputPath, spec: requireSpec(context.args.spec), signal:context.signal });
    context.addArtifact({
      kind: "document",
      title: path.basename(outputPath),
      mimeType: PPTX_MIME,
      metadata: {
        path: outputPath,
        officeOperation: "create",
        validation: result.validation,
      },
    });
    return {
      structuredContent: { operation, ...result },

    };
  },
};
