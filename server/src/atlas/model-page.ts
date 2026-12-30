import type { ReadResponse, SearchResult } from "@ui-chat-mira/atlas";
import { projectHarnessResultForLlm } from "@/harness/llm-content";
import { mcpBadRequest } from "@/tools/core/errors";
import { fitsToolPage } from "@/tools/core/model-page";

// The internal MCP emits one JSON text block. Never cut through JSON, remove
// source identities or reissue a search (which may consume an embedding call).
const fits = (text: string) => fitsToolPage(text) && projectHarnessResultForLlm(text)?.truncated === false;

function searchPage(response: { results: SearchResult[] }) {
  const continuations = response.results.map(hit => ({
    tool: "atlas_read",
    arguments: { document_id: hit.documentId, document_version: hit.documentVersion, chunk_id: hit.chunkId },
  }));
  for (let kept = response.results.length - 1; kept >= 0; kept--) {
    const text = JSON.stringify({
      ...response, results: response.results.slice(0, kept), truncated: true,
      continuations: continuations.slice(kept),
    });
    if (fits(text)) return text;
  }
}

function readPage(response: ReadResponse) {
  const { document, range, chunk, content, maxChars } = response;
  const raw = chunk?.text ?? content ?? "";
  let best: string | undefined;
  let low = 1, high = raw.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const end = /[\ud800-\udbff]/.test(raw[mid - 1]) ? mid - 1 : mid;
    if (!end) {
      low = mid + 1;
      continue;
    }
    const part = raw.slice(0, end);
    // An absolute offset is required here. Sending the same chunk_id again
    // would yield the same prefix if the model window is still small.
    const next = range.startOffset + end;
    const text = JSON.stringify({
      ...response, ...(chunk ? { chunk: { ...chunk, text: part } } : { content: part }),
      range: { startOffset: range.startOffset, endOffset: next }, nextOffset: next, truncated: true,
      continuation: {
        tool: "atlas_read",
        arguments: {
          document_id: document.id, document_version: document.contentVersion, start_offset: next,
          max_chars: chunk ? Math.min(maxChars, chunk.endOffset - next) : maxChars,
        },
      },
    });
    if (fits(text)) {
      best = text;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

export function atlasModelPage(text: string) {
  const response = JSON.parse(text);
  // The source contract uses UTF-16 offsets and may have cut a surrogate
  // pair at max_chars before the model budget is applied.
  const split = response.tool === "atlas_read" && response.truncated &&
    /[\ud800-\udbff]$/.test(response.chunk?.text ?? response.content);
  if (!split && fits(text)) return text;
  const page = response.tool === "atlas_search" ? searchPage(response)
    : response.tool === "atlas_read" ? readPage(response) : undefined;
  if (!page) throw mcpBadRequest("No room for a complete Atlas result with source references. Reduce context or increase the tool budget.");
  return page;
}
