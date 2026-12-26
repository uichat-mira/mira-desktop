const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/;
const TOKEN_PATTERN = /[a-z0-9]+(?:[._-][a-z0-9]+)*|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]+/g;

/**
 * Explicit Chinese tokenization for the lexical comparison.
 *
 * SQLite FTS5's `unicode61` tokenizer treats a whole CJK run as one token,
 * which makes normal Chinese queries fail unless the exact run is repeated.
 * ICU is not available in the bundled SQLite builds, so this POC uses the
 * classic CJK bigram scheme: a CJK run becomes overlapping two-character
 * tokens (single character runs stay as-is), and Latin/number runs stay as
 * word tokens. The same tokenizer is applied to FTS5 storage/query and to
 * the Orama index. FTS5 unicode61 can additionally split punctuation-joined
 * Latin tokens; exact lexical token parity is not guaranteed.
 *
 * The input token sets are deduplicated before engine-specific tokenization.
 * Known limitation: single-character Chinese queries and non-contiguous
 * phrase matching are weaker than a dictionary/ICU segmenter.
 */
export function tokenize(raw: string): string[] {
  const tokens = new Set<string>();
  const lower = raw.toLowerCase();
  for (const match of lower.matchAll(TOKEN_PATTERN)) {
    const value = match[0];
    if (CJK_RUN.test(value)) {
      const chars = [...value];
      if (chars.length === 1) {
        tokens.add(chars[0]);
      }
      for (let i = 0; i < chars.length - 1; i += 1) {
        tokens.add(chars[i] + chars[i + 1]);
      }
    } else {
      tokens.add(value);
    }
  }
  return [...tokens];
}

/** Space joined tokens, stored in the FTS5 `tokens` column. */
export function tokenizeForStorage(text: string): string {
  return tokenize(text).join(' ');
}
