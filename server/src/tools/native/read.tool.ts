import { scheduledRead } from "@/schedules/read-scope";
import { skillReadScope, readScopedSkill, hashSkillBody } from "@/skills/native-read";
import { loadSkillResource } from "@/skills/context/index.js";
import { createArtifact } from "../core/artifacts.js";
import type { ToolInvocationEventInput, ToolImplementation } from "../core/definitions.js";
import { mcpBadRequest } from "../core/errors.js";
import { executeGenericRead, sliceGenericText } from "../read/generic.js";
import { fitReadPage, readPosition, readVersion, type ReadPosition } from "../read/text-page.js";
import { emitArtifacts } from "./artifact-utils.js";

const SKILL_RESOURCE_PREFIX = "skill://";
const NORMALIZED_SKILL_RESOURCE_PREFIX = "skill:/";

const canonicalizeSkillResourceUri = (value: string) => {
  if (value.startsWith(SKILL_RESOURCE_PREFIX)) return value;
  if (value.startsWith(NORMALIZED_SKILL_RESOURCE_PREFIX)) {
    return `${SKILL_RESOURCE_PREFIX}${value.slice(NORMALIZED_SKILL_RESOURCE_PREFIX.length)}`;
  }
  return null;
};

const parseSkillId = (uri: string) => {
  const match = /^skill:\/\/([^/]+)\/.+/.exec(uri);
  if (!match?.[1]) throw mcpBadRequest(`Invalid skill resource URI: ${uri}`);
  return match[1];
};

const executeSkillResourceRead = async (input: {
  uri: string;
  from: ReadPosition;
  limit?: unknown;
  pushEvent?: (event: ToolInvocationEventInput) => void;
}) => {
  const skillId = parseSkillId(input.uri);
  const binding = skillReadScope.getStore();
  const loaded = binding ? await readScopedSkill(binding.scope, input.uri) : await loadSkillResource({ skillId, uri: input.uri });
  const hash = hashSkillBody(loaded.content);
  if (binding) binding.receipt = {uri: input.uri, hash};
  const sliced = sliceGenericText(loaded.content, {
    offset: input.from.offset,
    limit: input.limit,
  });

  input.pushEvent?.({
    type: "invocation:progress",
    message: `Generic read plan: skill-resource -> ${loaded.kind}`,
  });

  const contents = fitReadPage({
    type: "read" as const,
    path: input.uri,
    offset: sliced.offset,
    limit: sliced.limit,
    returnedCount: sliced.returnedCount,
    totalLines: sliced.totalLines,
    startLine: sliced.startLine,
    endLine: sliced.endLine,
    hasMore: sliced.hasMore,
    truncated: sliced.truncated,
    ...(sliced.nextOffset === undefined ? {} : { nextOffset: sliced.nextOffset }),
    source: {
      kind: "text" as const,
      mimeType: "text/markdown",
      text: sliced.text,
      metadata: {
        encoding: "utf-8" as const,
        sizeBytes: Buffer.byteLength(loaded.content, "utf8"),
        scheme: "skill",
        skillId,
        resourceKind: loaded.kind,
        resourceName: loaded.name,
        uri: loaded.uri,
      },
    },
  }, input.from, readVersion(input.uri + ":" + hash));
  const { source, ...range } = contents;

  return {
    contents,
    content: undefined,
    artifacts: [
      createArtifact({
        kind: "markdown",
        title: `Read ${input.uri}`,
        mimeType: "text/markdown",
        data: source.text,
        metadata: { ...source.metadata, ...range },
      }),
    ],
  };
};

export const readTool: ToolImplementation = {
  definition: {
    id: "read",
    title: "Read",
    description:
      "Read a known file or Skill resource for content inspection. Use list for direct directory children, glob when the path is unknown or pattern-based, and grep to locate text. Supported images return image content; Office-family files hand off to their Skill runtime.",
    domain: "read",
    source: "internal",
    mode: "sync",
    inputSchema: {
      type: "object",
      required: ["path"],
      additionalProperties: false,
      properties: {
        path: {
          type: "string",
          description: "Known file path (absolute external paths require existing approval) or skill:// resource URI.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Number of lines to skip for a new read.",
        },
        cursor: {
          type: "string",
          description: "Continue a text read with the previous nextCursor and the same path, without offset. A page may end inside a line.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          description: "Maximum text lines to return in this call.",
        },
      },
    },
    outputSchema: { type: "object" },
    tags: ["read", "file", "content"],
    behavior: { readOnly: true, openWorld: false },
    capabilities: {
      sideEffect: "none",
      requiresApproval: false,
      workspaceBound: true,
      workspaceBoundary: {
        argKeys: ["path"],
      },
    },
  },
  execute: async (context) => {
    const pathValue = context.args.path;
    if (typeof pathValue !== "string" || !pathValue.trim()) {
      throw mcpBadRequest("path is required");
    }

    const from = readPosition(context.args);
    const scoped = scheduledRead.getStore();
    if (scoped) {
      const { text, onPage } = await scoped(pathValue);
      const { text: body, ...window } = sliceGenericText(text, { offset: from.offset, limit: context.args.limit });
      const page = fitReadPage({
        type: "read", path: pathValue, ...window,
        source: { kind: "text" as const, mimeType: "text/plain", text: body },
      }, from, readVersion(pathValue + ":" + text));
      onPage?.(page);
      return { structuredContent: page };
    }
    const normalizedPath = pathValue.trim();
    const skillResourceUri = canonicalizeSkillResourceUri(normalizedPath);
    const result = skillResourceUri
      ? await executeSkillResourceRead({
          uri: skillResourceUri,
          from,
          limit: context.args.limit,
          pushEvent: context.pushEvent,
        })
      : await executeGenericRead({
          args: {
            path: normalizedPath,
            offset: from.offset,
            ...(context.args.limit !== undefined ? { limit: context.args.limit } : {}),
          },
          modelPage: from,
          approvedOutside: context.approval?.granted === true,
          environment: context.environment,
          pushEvent: context.pushEvent,
        });

    emitArtifacts(context, result.artifacts);
    return {
      ...(result.content?.length ? { content: result.content } : {}),
      structuredContent: result.contents,
    };
  },
};
