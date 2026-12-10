export const HARNESS_LLM_RESULT_CHAR_LIMIT = 24_000;
export const HARNESS_LLM_MAX_DEPTH = 12;
export const HARNESS_LLM_MAX_ARRAY_ITEMS = 200;
export const HARNESS_LLM_MAX_OBJECT_KEYS = 200;
export const HARNESS_LLM_MAX_STRING_CHARS = 20_000;

export interface HarnessLlmTextBlock {
  type: "text";
  text: string;
}

export interface HarnessLlmImageBlock {
  type: "image";
  data: string;
  mimeType: string;
  filename?: string;
}

export type HarnessLlmBlock = HarnessLlmTextBlock | HarnessLlmImageBlock;

export interface HarnessLlmContent {
  version: 1;
  source: "harness_result";
  blocks: HarnessLlmBlock[];
  truncated: boolean;
  originalCharCount: number;
  includedCharCount: number;
  omittedArrayItems: number;
  omittedObjectKeys: number;
  collectionPath?: string;
  collectionItemCount?: number;
}

type ProjectionStats = {
  omittedArrayItems: number;
  omittedObjectKeys: number;
  structuralTruncation: boolean;
  budgetTruncation: boolean;
};

type ArrayCandidate = {
  value: unknown[];
  path: string[];
};

/** The fair-collection path needs the largest top-level array. Detect it while
 * the normal projection already walks the same value, instead of walking the
 * result a second time after the size probe. Depth/path semantics match the
 * primary-array rule: arrays up to depth 6, largest wins, first wins ties. */
type CandidateTracker = {
  best: ArrayCandidate | null;
  path: string[];
};

const PRIMARY_ARRAY_MAX_DEPTH = 6;

const projectValue = (
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  stats: ProjectionStats,
  primaryArray?: unknown[],
  primaryArrayPath?: string,
  tracker?: CandidateTracker,
): unknown => {
  if (primaryArray !== undefined && value === primaryArray) {
    return `[${primaryArray.length} item(s) projected separately from ${primaryArrayPath || "root"}]`;
  }

  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value;
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "string") {
    if (value.length <= HARNESS_LLM_MAX_STRING_CHARS) {
      return value;
    }
    stats.structuralTruncation = true;
    return `${value.slice(0, HARNESS_LLM_MAX_STRING_CHARS)}\n...[string truncated; originalCharCount=${value.length}]`;
  }

  if (typeof value === "undefined") {
    return "[undefined]";
  }

  if (typeof value === "function" || typeof value === "symbol") {
    return `[${typeof value}]`;
  }

  if (depth >= HARNESS_LLM_MAX_DEPTH) {
    stats.structuralTruncation = true;
    return "[max depth reached]";
  }

  if (typeof value !== "object") {
    return String(value);
  }

  if (seen.has(value)) {
    return "[circular reference]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    if (
      tracker &&
      depth <= PRIMARY_ARRAY_MAX_DEPTH &&
      value.length > 1 &&
      (!tracker.best || value.length > tracker.best.value.length)
    ) {
      tracker.best = { value, path: [...tracker.path] };
    }
    const projected = value
      .slice(0, HARNESS_LLM_MAX_ARRAY_ITEMS)
      .map((item, index) => {
        tracker?.path.push(String(index));
        const projectedItem = projectValue(
          item,
          depth + 1,
          seen,
          stats,
          primaryArray,
          primaryArrayPath,
          tracker,
        );
        tracker?.path.pop();
        return projectedItem;
      });
    if (value.length > HARNESS_LLM_MAX_ARRAY_ITEMS) {
      const omitted = value.length - HARNESS_LLM_MAX_ARRAY_ITEMS;
      stats.omittedArrayItems += omitted;
      stats.structuralTruncation = true;
      projected.push(`[${omitted} array item(s) omitted]`);
    }
    return projected;
  }

  const entries = Object.entries(value);
  const projected: Record<string, unknown> = {};
  for (const [key, entryValue] of entries.slice(0, HARNESS_LLM_MAX_OBJECT_KEYS)) {
    tracker?.path.push(key);
    projected[key] = projectValue(
      entryValue,
      depth + 1,
      seen,
      stats,
      primaryArray,
      primaryArrayPath,
      tracker,
    );
    tracker?.path.pop();
  }
  if (entries.length > HARNESS_LLM_MAX_OBJECT_KEYS) {
    const omitted = entries.length - HARNESS_LLM_MAX_OBJECT_KEYS;
    stats.omittedObjectKeys += omitted;
    stats.structuralTruncation = true;
    projected.__omittedKeys = omitted;
  }
  return projected;
};

const serializeProjectedValue = (
  value: unknown,
  stats: ProjectionStats,
  primaryArray?: unknown[],
  primaryArrayPath?: string,
  tracker?: CandidateTracker,
): string => {
  try {
    const projected = projectValue(
      value,
      0,
      new WeakSet<object>(),
      stats,
      primaryArray,
      primaryArrayPath,
      tracker,
    );
    return typeof projected === "string"
      ? projected
      : JSON.stringify(projected, null, 2) ?? "[unserializable result]";
  } catch (error) {
    stats.structuralTruncation = true;
    return `[Harness result serialization failed: ${
      error instanceof Error ? error.message : String(error)
    }]`;
  }
};

const boundText = (
  text: string,
  limit: number,
  stats: ProjectionStats,
  marker: string,
) => {
  if (text.length <= limit) {
    return text;
  }
  stats.budgetTruncation = true;
  const boundedLength = Math.max(0, limit - marker.length);
  return `${text.slice(0, boundedLength).trimEnd()}${marker.slice(0, limit)}`;
};

const serializeCollectionFairly = (
  result: unknown,
  candidate: ArrayCandidate,
  charLimit: number,
  stats: ProjectionStats,
) => {
  const collectionPath = candidate.path.length ? candidate.path.join(".") : "root";
  const selectedItems = candidate.value.slice(0, HARNESS_LLM_MAX_ARRAY_ITEMS);
  if (candidate.value.length > selectedItems.length) {
    const omitted = candidate.value.length - selectedItems.length;
    stats.omittedArrayItems += omitted;
    stats.structuralTruncation = true;
  }

  const metadataRaw = serializeProjectedValue(
    result,
    stats,
    candidate.value,
    collectionPath,
  );
  const metadataBudget = Math.min(4_000, Math.max(800, Math.floor(charLimit * 0.2)));
  const metadata = boundText(
    metadataRaw,
    metadataBudget,
    stats,
    "\n...[collection metadata clipped]",
  );
  const collectionHeader = [
    `collectionPath: ${collectionPath}`,
    `collectionItemCount: ${candidate.value.length}`,
    `includedCollectionItems: ${selectedItems.length}`,
    "collectionItems:",
  ].join("\n");
  const itemHeaders = selectedItems.map(
    (_item, index) => `[${index + 1}/${candidate.value.length}]`,
  );
  const fixedChars =
    metadata.length +
    collectionHeader.length +
    itemHeaders.reduce((sum, header) => sum + header.length + 2, 0) +
    selectedItems.length * 2;
  const availableForItems = Math.max(0, charLimit - fixedChars);
  const perItemBudget = selectedItems.length
    ? Math.max(32, Math.floor(availableForItems / selectedItems.length))
    : 0;
  let originalItemChars = 0;
  const itemSections = selectedItems.map((item, index) => {
    const raw = serializeProjectedValue(item, stats);
    originalItemChars += raw.length;
    const bounded = boundText(raw, perItemBudget, stats, "...[item clipped]");
    return `${itemHeaders[index]}\n${bounded}`;
  });

  const omittedMarker =
    candidate.value.length > selectedItems.length
      ? `\n[${candidate.value.length - selectedItems.length} collection item(s) omitted]`
      : "";
  const text = [metadata, collectionHeader, ...itemSections].join("\n\n") + omittedMarker;
  return {
    text: boundText(
      text,
      charLimit,
      stats,
      "\n...[Harness collection result clipped by total LLM budget]",
    ),
    collectionPath,
    collectionItemCount: candidate.value.length,
    originalCharCount: metadataRaw.length + originalItemChars,
  };
};

export const projectHarnessResultForLlm = (
  result: unknown,
  charLimit = HARNESS_LLM_RESULT_CHAR_LIMIT,
): HarnessLlmContent | undefined => {
  if (typeof result === "undefined" || charLimit <= 0) {
    return undefined;
  }

  let stats: ProjectionStats = {
    omittedArrayItems: 0,
    omittedObjectKeys: 0,
    structuralTruncation: false,
    budgetTruncation: false,
  };
  // A complete result is already the tool's response. Collection distribution
  // is only needed when the normal projection would exceed the output budget.
  // The primary-array candidate is collected during that same projection; the
  // size probe is the only serialization the short path performs.
  const tracker: CandidateTracker = { best: null, path: [] };
  const serialized = serializeProjectedValue(result, stats, undefined, undefined, tracker);
  const primaryArray = serialized.length > charLimit ? tracker.best : null;
  let text: string;
  let originalCharCount = serialized.length;
  let collectionPath: string | undefined;
  let collectionItemCount: number | undefined;

  if (primaryArray) {
    stats = { omittedArrayItems: 0, omittedObjectKeys: 0, structuralTruncation: false, budgetTruncation: false };
    const projected = serializeCollectionFairly(result, primaryArray, charLimit, stats);
    text = projected.text;
    originalCharCount = projected.originalCharCount;
    collectionPath = projected.collectionPath;
    collectionItemCount = projected.collectionItemCount;
  } else {
    text = boundText(serialized, charLimit, stats,
      `\n...[Harness result truncated by LLM budget; originalCharCount=${serialized.length}]`);
  }
  // Keep diagnostic counters alongside content, not in the model transcript.
  // Structural clipping already has an explicit marker at the affected value.
  const truncated = stats.structuralTruncation || stats.budgetTruncation;

  return {
    version: 1,
    source: "harness_result",
    blocks: [
      {
        type: "text",
        text: text || "(empty result)",
      },
    ],
    truncated,
    originalCharCount,
    includedCharCount: text.length,
    omittedArrayItems: stats.omittedArrayItems,
    omittedObjectKeys: stats.omittedObjectKeys,
    ...(collectionPath ? { collectionPath } : {}),
    ...(typeof collectionItemCount === "number"
      ? { collectionItemCount }
      : {}),
  };
};

export const projectHarnessContentForLlm = (
  content: Array<{ type: string; [key: string]: unknown }> | undefined,
  charLimit = HARNESS_LLM_RESULT_CHAR_LIMIT,
): HarnessLlmContent | undefined => {
  if (!content?.length) return undefined;

  const imageBlocks: HarnessLlmImageBlock[] = content.flatMap((block) => {
    if (
      block.type !== "image" ||
      typeof block.data !== "string" ||
      !block.data ||
      typeof block.mimeType !== "string" ||
      !block.mimeType
    ) {
      return [];
    }
    return [
      {
        type: "image" as const,
        data: block.data,
        mimeType: block.mimeType,
        ...(typeof block.filename === "string" && block.filename
          ? { filename: block.filename }
          : {}),
      },
    ];
  });

  const textualBlocks = content.filter((block) => block.type !== "image");
  const projectedText =
    textualBlocks.length === 0
      ? undefined
      : textualBlocks.length === 1 && textualBlocks[0].type === "json" && "json" in textualBlocks[0]
        ? projectHarnessResultForLlm(textualBlocks[0].json, charLimit)
        : textualBlocks.every(
            (block) => block.type === "text" && typeof block.text === "string",
          )
        ? projectHarnessResultForLlm(
            textualBlocks.map((block) => block.text as string).join("\n\n"),
            charLimit,
          )
        : projectHarnessResultForLlm(
            textualBlocks.map((block) => {
              if (block.type === "text" && typeof block.text === "string") {
                return block.text;
              }
              if (block.type === "json" && "json" in block) {
                return block.json;
              }
              const { data: _data, blob: _blob, ...rest } = block;
              return rest;
            }),
            charLimit,
          );

  if (!projectedText && imageBlocks.length === 0) {
    return undefined;
  }

  return {
    version: 1,
    source: "harness_result",
    blocks: [...(projectedText?.blocks ?? []), ...imageBlocks],
    truncated: projectedText?.truncated ?? false,
    originalCharCount: projectedText?.originalCharCount ?? 0,
    includedCharCount: projectedText?.includedCharCount ?? 0,
    omittedArrayItems: projectedText?.omittedArrayItems ?? 0,
    omittedObjectKeys: projectedText?.omittedObjectKeys ?? 0,
    ...(projectedText?.collectionPath
      ? { collectionPath: projectedText.collectionPath }
      : {}),
    ...(typeof projectedText?.collectionItemCount === "number"
      ? { collectionItemCount: projectedText.collectionItemCount }
      : {}),
  };
};

export const getHarnessLlmContentText = (
  content: HarnessLlmContent | undefined,
) =>
  content?.blocks
    .filter(
      (block): block is HarnessLlmTextBlock =>
        block.type === "text" && block.text.trim().length > 0,
    )
    .map((block) => block.text)
    .join("\n\n") ?? "";

export const projectHarnessTextOnlyContent = (
  content: HarnessLlmContent | undefined,
): HarnessLlmContent | undefined => {
  if (!content) return undefined;
  const blocks = content.blocks.filter(
    (block): block is HarnessLlmTextBlock => block.type === "text",
  );
  return blocks.length > 0 ? { ...content, blocks } : undefined;
};

export const getHarnessLlmContentImages = (
  content: HarnessLlmContent | undefined,
) =>
  content?.blocks.filter(
    (block): block is HarnessLlmImageBlock => block.type === "image",
  ) ?? [];
