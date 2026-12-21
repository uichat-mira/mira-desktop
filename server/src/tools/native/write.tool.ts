import { hashSkillBody, readScopedSkillBytes, skillReadScope } from "@/skills/native-read.js";
import type { ToolImplementation } from "../core/definitions.js";
import { mcpBadRequest } from "../core/errors.js";
import {
  createFileMutationStructuredResult,
  emitFileMutationArtifact,
} from "./file-mutation-artifact.js";
import { executeWriteMutation } from "../file-mutation/runtime.js";

export const writeTool: ToolImplementation = {
  definition: {
    id: "write",
    title: "Write",
    description:
      "Write one file from content or copy a Skill resource byte-for-byte from skillUri (create only). Use this for file creation or intentional whole-file replacement; use edit for localized changes that should preserve unrelated content. Existing files require overwrite=true.",
    domain: "edit",
    source: "internal",
    mode: "sync",
    inputSchema: {
      type: "object",
      required: ["path"],
      additionalProperties: false,
      properties: {
        path: {
          type: "string",
          description: "Workspace file path to create or replace.",
        },
        content: {
          type: "string",
          description: "Complete desired file contents, not a patch or fragment.",
        },
        skillUri: {
          type: "string",
          description: "Instead of content, copy a granted skill://name/path resource to a new workspace file. Does not execute it.",
        },
        overwrite: {
          type: "boolean",
          description: "Must be true to replace an existing file; omitted/false is create-only.",
        },
      },
    },
    outputSchema: { type: "object" },
    tags: ["workspace", "edit", "write", "file"],
    behavior: { readOnly: false, destructive: true, idempotent: false, openWorld: false },
    capabilities: {
      sideEffect: "local-write",
      requiresApproval: true,
      workspaceBound: true,
      workspaceBoundary: {
        argKeys: ["path"],
      },
    },
  },
  execute: async (context) => {
    if (typeof context.args.path !== "string") {
      throw mcpBadRequest("path is required");
    }
    const {skillUri, content} = context.args;
    let source: string | Buffer;
    if (typeof skillUri === "string") {
      if (content !== undefined || context.args.overwrite === true) throw mcpBadRequest("skillUri requires a new file without content or overwrite");
      const binding = skillReadScope.getStore();
      if (!binding) throw mcpBadRequest("Skill resource requires a governed read scope");
      source = await readScopedSkillBytes(binding.scope, skillUri);
      binding.receipt = {uri: skillUri, hash: hashSkillBody(source)};
    } else {
      if (typeof content !== "string") throw mcpBadRequest("content or skillUri is required");
      source = content;
    }

    const result = await executeWriteMutation(
      {
        path: context.args.path,
        content: source,
        overwrite: context.args.overwrite === true,
      },
      {
        signal: context.signal,
        pushEvent: context.pushEvent,
      },
    );
    const artifact = emitFileMutationArtifact(context, result);

    return {
      structuredContent: createFileMutationStructuredResult(
        result,
        artifact.id,
      ),
    };
  },
};
