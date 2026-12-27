/** Single equal, inserted, or deleted word-level diff span between artifact revisions. */
export type WordDiffSpan = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Progressive slice of word-level diff spans revealed during streaming artifact updates. */
export type StreamedWordDiffResult = Readonly<{
  complete: boolean;
  spans: readonly WordDiffSpan[];
  totalWords: number;
  visibleWordCount: number;
}>;

const DEFAULT_MAX_LCS_CELLS = 250_000;

function tokenizeWords(text: string): string[] {
  if (text.length === 0) return [];
  const matches = text.match(/\S+|\s+/g);

  return matches ?? [];
}

function pushSpan(
  spans: Array<{ kind: WordDiffSpan['kind']; text: string }>,
  kind: WordDiffSpan['kind'],
  text: string
): void {
  if (text.length === 0) return;
  const last = spans.at(-1);
  if (last && last.kind === kind) {
    last.text += text;

    return;
  }
  spans.push({ kind, text });
}

function countNonWhitespaceTokens(tokens: readonly string[]): number {
  let count = 0;
  for (const token of tokens) {
    if (/\S/.test(token)) count += 1;
  }
  return count;
}

function countWordsInText(text: string): number {
  return text.match(/\S+/g)?.length ?? 0;
}

// Collapse whitespace-only equal bridges between adjacent edits so replaced
// phrases read as one deleted run followed by one inserted run.
function coalesceWhitespaceBridges(
  rawSpans: readonly WordDiffSpan[]
): Array<{ kind: WordDiffSpan['kind']; text: string }> {
  const out: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
  let delBuf = '';
  let insBuf = '';

  const flush = () => {
    if (delBuf.length > 0) {
      pushSpan(out, 'delete', delBuf);
      delBuf = '';
    }
    if (insBuf.length > 0) {
      pushSpan(out, 'insert', insBuf);
      insBuf = '';
    }
  };

  for (let index = 0; index < rawSpans.length; index += 1) {
    const span = rawSpans[index];
    if (span.kind === 'delete') {
      delBuf += span.text;
      continue;
    }
    if (span.kind === 'insert') {
      insBuf += span.text;
      continue;
    }

    const hasOpenEdit = delBuf.length > 0 || insBuf.length > 0;
    const next = rawSpans[index + 1];
    if (hasOpenEdit && next && next.kind !== 'equal' && !/\S/.test(span.text)) {
      delBuf += span.text;
      insBuf += span.text;
      continue;
    }

    flush();
    pushSpan(out, 'equal', span.text);
  }

  flush();
  return out;
}

const REWRITE_COLLAPSE_MIN_CHANGED_WORDS = 3;

const REWRITE_COLLAPSE_MAX_KEPT_RATIO = 0.4;

const REWRITE_COLLAPSE_FRAGMENTED_GROUPS = 3;

const REWRITE_COLLAPSE_FRAGMENTED_MAX_KEPT_RATIO = 0.55;

const REWRITE_COLLAPSE_MAX_AFFIX_WORDS = 2;

function countEditGroups(spans: readonly WordDiffSpan[]): number {
  let groups = 0;
  let inEdit = false;
  for (const span of spans) {
    if (span.kind === 'equal') {
      inEdit = false;
    } else if (!inEdit) {
      groups += 1;
      inEdit = true;
    }
  }
  return groups;
}

// Shift shared boundary whitespace out of the leading edge of a deleted or
// inserted span so a line wrap never paints a dangling space sliver before the
// changed word.
function normalizeBoundaryWhitespace(
  spans: Array<{ kind: WordDiffSpan['kind']; text: string }>
): Array<{ kind: WordDiffSpan['kind']; text: string }> {
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1];
    const curr = spans[i];
    if (prev.kind !== 'equal' || curr.kind === 'equal') continue;

    const lead = curr.text.match(/^(\s+)/)?.[1];
    if (!lead || /\s$/.test(prev.text)) continue;

    const next = spans[i + 1];
    if (
      next &&
      next.kind !== 'equal' &&
      next.kind !== curr.kind &&
      next.text.startsWith(lead)
    ) {
      prev.text += lead;
      curr.text = curr.text.slice(lead.length);
      next.text = next.text.slice(lead.length);
      continue;
    }

    if (next && next.kind === 'equal' && next.text.startsWith(lead)) {
      prev.text += lead;
      curr.text = curr.text.slice(lead.length) + lead;
      next.text = next.text.slice(lead.length);
    }
  }

  return spans.filter((span) => span.text.length > 0);
}

/**
 * Deterministic word-level diff bounded by flat `Int32Array` cell count
 * (`m * n <= maxCells`, default 250,000 = <= 1 MB) after common prefix/suffix
 * trimming. Falls back to linear prefix/suffix diff above the cell cap.
 */
export function diffWords(
  beforeText: string,
  afterText: string,
  maxCells: number = DEFAULT_MAX_LCS_CELLS
): readonly WordDiffSpan[] {
  if (beforeText === afterText) {
    return beforeText.length > 0 ? [{ kind: 'equal', text: beforeText }] : [];
  }

  const beforeTokens = tokenizeWords(beforeText);
  const afterTokens = tokenizeWords(afterText);

  let prefix = 0;
  const minLen = Math.min(beforeTokens.length, afterTokens.length);
  while (prefix < minLen && beforeTokens[prefix] === afterTokens[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeTokens[beforeTokens.length - 1 - suffix] ===
      afterTokens[afterTokens.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const spans: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
  if (prefix > 0) {
    pushSpan(spans, 'equal', beforeTokens.slice(0, prefix).join(''));
  }

  const aMid = beforeTokens.slice(prefix, beforeTokens.length - suffix);
  const bMid = afterTokens.slice(prefix, afterTokens.length - suffix);
  const m = aMid.length;
  const n = bMid.length;

  const cellLimit =
    Number.isFinite(maxCells) && maxCells > 0
      ? Math.floor(maxCells)
      : DEFAULT_MAX_LCS_CELLS;

  if (m === 0) {
    if (n > 0) pushSpan(spans, 'insert', bMid.join(''));
  } else if (n === 0) {
    pushSpan(spans, 'delete', aMid.join(''));
  } else if (m * n > cellLimit) {
    pushSpan(spans, 'delete', aMid.join(''));
    pushSpan(spans, 'insert', bMid.join(''));
  } else {
    const cols = n + 1;
    const dp = new Int32Array((m + 1) * cols);

    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * cols;
      const nextRowOffset = (i + 1) * cols;
      for (let j = n - 1; j >= 0; j -= 1) {
        if (aMid[i] === bMid[j]) {
          dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
        } else {
          const down = dp[nextRowOffset + j];
          const right = dp[rowOffset + j + 1];
          dp[rowOffset + j] = down >= right ? down : right;
        }
      }
    }

    const rawMid: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        pushSpan(rawMid, 'equal', aMid[i]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
        pushSpan(rawMid, 'delete', aMid[i]);
        i += 1;
      } else {
        pushSpan(rawMid, 'insert', bMid[j]);
        j += 1;
      }
    }
    while (i < m) {
      pushSpan(rawMid, 'delete', aMid[i]);
      i += 1;
    }
    while (j < n) {
      pushSpan(rawMid, 'insert', bMid[j]);
      j += 1;
    }

    const cleanedMid = coalesceWhitespaceBridges(rawMid);
    const beforeWords = countNonWhitespaceTokens(beforeTokens);
    const afterWords = countNonWhitespaceTokens(afterTokens);
    const prefixWords = countNonWhitespaceTokens(beforeTokens.slice(0, prefix));
    const suffixWords =
      suffix > 0
        ? countNonWhitespaceTokens(
            beforeTokens.slice(beforeTokens.length - suffix)
          )
        : 0;
    let midKeptWords = 0;
    for (const span of cleanedMid) {
      if (span.kind === 'equal') {
        midKeptWords += countWordsInText(span.text);
      }
    }
    const keptWords = prefixWords + midKeptWords + suffixWords;
    const deletedWords = beforeWords - keptWords;
    const insertedWords = afterWords - keptWords;
    const maxWords = Math.max(beforeWords, afterWords);
    const editGroups = countEditGroups(cleanedMid);
    const isLowOverlapRewrite =
      keptWords / maxWords < REWRITE_COLLAPSE_MAX_KEPT_RATIO;
    const isFragmentedRewrite =
      editGroups >= REWRITE_COLLAPSE_FRAGMENTED_GROUPS &&
      keptWords / maxWords < REWRITE_COLLAPSE_FRAGMENTED_MAX_KEPT_RATIO;

    if (
      editGroups >= 2 &&
      deletedWords >= REWRITE_COLLAPSE_MIN_CHANGED_WORDS &&
      insertedWords >= REWRITE_COLLAPSE_MIN_CHANGED_WORDS &&
      maxWords > 0 &&
      (isLowOverlapRewrite || isFragmentedRewrite)
    ) {
      if (
        prefixWords <= REWRITE_COLLAPSE_MAX_AFFIX_WORDS &&
        suffixWords <= REWRITE_COLLAPSE_MAX_AFFIX_WORDS
      ) {
        return [
          { kind: 'delete', text: beforeText },
          { kind: 'insert', text: afterText },
        ];
      }
      pushSpan(spans, 'delete', aMid.join(''));
      pushSpan(spans, 'insert', bMid.join(''));
    } else {
      for (const span of cleanedMid) {
        pushSpan(spans, span.kind, span.text);
      }
    }
  }

  if (suffix > 0) {
    pushSpan(
      spans,
      'equal',
      beforeTokens.slice(beforeTokens.length - suffix).join('')
    );
  }

  return normalizeBoundaryWhitespace(spans);
}

function revealInsertSpanWords(
  text: string,
  maxWords: number
): Readonly<{ revealed: string; usedWords: number }> {
  if (maxWords <= 0 || !text) return { revealed: '', usedWords: 0 };
  const tokens = tokenizeWords(text);
  let words = 0;
  let endTokenIndex = -1;

  for (let i = 0; i < tokens.length; i += 1) {
    if (/\S/.test(tokens[i])) {
      words += 1;
      if (words <= maxWords) {
        endTokenIndex = i;
      }
      if (words === maxWords) break;
    }
  }

  if (endTokenIndex < 0) return { revealed: '', usedWords: 0 };
  if (words < maxWords) {
    return { revealed: text, usedWords: words };
  }

  return {
    revealed: tokens.slice(0, endTokenIndex + 1).join(''),
    usedWords: words,
  };
}

/**
 * Computes a progressive word-level tracked diff for streamed agent rewrites.
 * Fixes the diff structure up front and only grows inserted spans so words
 * never un-strike or rearrange mid-stream.
 */
export function computeStreamedWordDiff(
  beforeText: string,
  afterText: string,
  revealedWords?: number
): StreamedWordDiffResult {
  const finalSpans = diffWords(beforeText, afterText);
  const totalWords = countWordsInText(afterText);

  if (revealedWords === undefined) {
    return {
      complete: true,
      spans: finalSpans,
      totalWords,
      visibleWordCount: totalWords,
    };
  }

  const clamped =
    Number.isFinite(revealedWords) && revealedWords > 0
      ? Math.min(totalWords, Math.floor(revealedWords))
      : 0;

  if (clamped >= totalWords) {
    return {
      complete: true,
      spans: finalSpans,
      totalWords,
      visibleWordCount: totalWords,
    };
  }

  let remaining = clamped;
  const spans: WordDiffSpan[] = [];

  for (const span of finalSpans) {
    if (span.kind === 'delete') {
      pushSpan(spans, 'delete', span.text);
      continue;
    }
    if (span.kind === 'equal') {
      pushSpan(spans, 'equal', span.text);
      remaining = Math.max(0, remaining - countWordsInText(span.text));
      continue;
    }
    if (remaining <= 0) continue;
    const { revealed, usedWords } = revealInsertSpanWords(span.text, remaining);
    if (revealed) {
      pushSpan(spans, 'insert', revealed);
    }
    remaining = Math.max(0, remaining - usedWords);
  }

  return {
    complete: false,
    spans,
    totalWords,
    visibleWordCount: clamped,
  };
}
