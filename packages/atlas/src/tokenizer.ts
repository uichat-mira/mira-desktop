const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/;
const TOKEN_PATTERN = /[a-z0-9]+(?:[._-][a-z0-9]+)*|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/g;

/**
 * Explicit Chinese tokenization for the FTS5 baseline.
 *
 * SQLite FTS5 `unicode61` treats a whole CJK run as one token, which makes
 * normal Chinese queries fail unless the exact run is repeated. ICU is not
 * available in the bundled SQLite builds, so a CJK run becomes overlapping
 * two-character tokens (single-character runs stay as-is); Latin and number
 * runs stay word tokens. Known limitation: single-character Chinese queries
 * and non-contiguous phrase matching are weaker than a dictionary segmenter.
 */
export function tokenize(raw: string): string[] {
  const tokens = new Set<string>();
  const lower = raw.toLowerCase();
  for (const match of lower.matchAll(TOKEN_PATTERN)) {
    const value = match[0];
    if (CJK_RUN.test(value)) {
      const chars = [...value];
      if (chars.length === 1) tokens.add(chars[0]);
      for (let index = 0; index < chars.length - 1; index += 1) {
        tokens.add(chars[index] + chars[index + 1]);
      }
    } else {
      tokens.add(value);
    }
  }
  return [...tokens];
}

/** Space joined tokens stored in the FTS5 `tokens` column. */
export function tokenizeForStorage(text: string): string {
  return tokenize(text).join(' ');
}

/** Escape a token for a quoted FTS5 expression. */
export function quoteFtsToken(token: string): string {
  return `"${token.replace(/"/g, '""')}"`;
}
