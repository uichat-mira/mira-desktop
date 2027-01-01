import { CHUNK_STRATEGY } from './config.ts';

export interface ChunkSpan {
  ordinal: number;
  start: number;
  end: number;
  text: string;
}

interface Segment {
  start: number;
  end: number;
}

const SENTENCE_BOUNDARY = /[^。！？!?\n]+[。！？!?]?/g;

function segmentsOf(paragraph: string, offset: number): Segment[] {
  const segments: Segment[] = [];
  for (const match of paragraph.matchAll(SENTENCE_BOUNDARY)) {
    const raw = match[0];
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const start = offset + (match.index ?? 0) + leading;
    const end = offset + (match.index ?? 0) + raw.length - trailing;
    if (end > start) segments.push({ start, end });
  }
  return segments;
}

/**
 * Normalized text is a derived, search-friendly copy. Chunk offsets always
 * address the original `content`, including CRLF line endings, so source
 * locators remain exact even when normalization changes line endings.
 */
export function normalizeText(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

/**
 * Deterministic sentence-window chunker.
 *
 * Paragraphs are split into sentences; sentences accumulate up to
 * CHUNK_STRATEGY.maxChars. One sentence is re-used as overlap when it fits in
 * CHUNK_STRATEGY.overlapChars. Character offsets always point into the
 * original document so reads can return locatable source text.
 */
export function chunkText(text: string): ChunkSpan[] {
  const paragraphPattern = /[^\n]+(?:\n(?!\s*\n)[^\n]+)*/g;
  const windows: Array<{ start: number; end: number }> = [];

  for (const paragraph of text.matchAll(paragraphPattern)) {
    const paragraphStart = paragraph.index ?? 0;
    const segments = segmentsOf(paragraph[0], paragraphStart);
    let current: { start: number; end: number; segments: Segment[] } | null = null;

    for (const segment of segments) {
      const segmentLength = segment.end - segment.start;
      if (current && segment.end - current.start > CHUNK_STRATEGY.maxChars) {
        windows.push({ start: current.start, end: current.end });
        const closing: { start: number; end: number; segments: Segment[] } = current;
        const overlapSegments: Segment[] = closing.segments.filter(
          (candidate) => closing.end - candidate.start <= CHUNK_STRATEGY.overlapChars,
        );
        current = {
          start: overlapSegments[0]?.start ?? segment.start,
          end: closing.end,
          segments: overlapSegments,
        };
      }
      if (!current) {
        current = { start: segment.start, end: segment.end, segments: [segment] };
      } else {
        current.end = segment.end;
        current.segments.push(segment);
      }
      if (segmentLength > CHUNK_STRATEGY.maxChars) {
        windows.push({ start: current.start, end: current.end });
        current = null;
      }
    }
    if (current) windows.push({ start: current.start, end: current.end });
  }

  return windows
    .map((window) => {
      const slice = text.slice(window.start, window.end);
      const leading = slice.length - slice.trimStart().length;
      const trailing = slice.length - slice.trimEnd().length;
      const start = window.start + leading;
      const end = window.end - trailing;
      return { start, end, text: text.slice(start, end) };
    })
    .filter((chunk) => chunk.text.length > 0)
    .map((chunk, ordinal) => ({ ...chunk, ordinal }));
}
