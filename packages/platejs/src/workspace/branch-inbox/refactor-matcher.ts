/** Interface defining workspace refactor query in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorQuery {
  readonly allowRegex?: boolean;
  readonly caseSensitive?: boolean;
  readonly find: string;
  readonly maxReplacements?: number;
  readonly regex?: boolean;
  readonly replace: string;
  readonly wholeWord?: boolean;
}

/** Interface defining workspace refactor match preview in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorMatchPreview {
  readonly afterSnippet: string;
  readonly beforeSnippet: string;
  readonly blockId?: string;
  readonly matchedText: string;
  readonly rootName: string;
}

const MAX_PATTERN_LENGTH = 256;
const MAX_PREVIEWS_PER_DOC = 12;

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasUnsafeRegexConstructs(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `Regex pattern exceeds ${MAX_PATTERN_LENGTH} characters.`;
  }
  if (/\\[1-9]|\\k</.test(pattern)) {
    return 'Backreferences are not allowed in workspace refactor regexes.';
  }
  if (/\(\?<[=!]/.test(pattern)) {
    return 'Lookbehind assertions are not allowed in workspace refactor regexes.';
  }
  // Reject nested quantifiers such as `(a+)+`, `(a*)*`, `(a{1,5})+`, `([a-z]+)+`
  if (/\([^()]*[+*?}][^()]*\)\s*[+*?{]/.test(pattern)) {
    return 'Nested quantifiers are rejected to prevent catastrophic backtracking.';
  }
  return null;
}

export function compileSafeRefactorMatcher(
  query: WorkspaceRefactorQuery
):
  | Readonly<{ ok: true; regex: RegExp }>
  | Readonly<{ error: string; ok: false }> {
  if (typeof query.find !== 'string' || query.find.length === 0) {
    return { error: 'Find query must be a non-empty string.', ok: false };
  }
  if (query.find.length > MAX_PATTERN_LENGTH) {
    return {
      error: `Find query exceeds ${MAX_PATTERN_LENGTH} characters.`,
      ok: false,
    };
  }
  if (query.regex === true && query.allowRegex === false) {
    return {
      error: 'Regular expression refactors are disabled by server policy.',
      ok: false,
    };
  }

  const flags = query.caseSensitive ? 'gu' : 'giu';
  let source: string;
  if (query.regex === true) {
    const unsafeReason = hasUnsafeRegexConstructs(query.find);
    if (unsafeReason) {
      return { error: unsafeReason, ok: false };
    }
    source = query.find;
  } else {
    source = escapeRegExp(query.find);
  }

  if (query.wholeWord === true) {
    source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(source, flags);
  } catch {
    return { error: 'Invalid regular expression syntax.', ok: false };
  }

  if (regex.test('')) {
    return {
      error: 'Zero-width patterns are rejected in workspace refactors.',
      ok: false,
    };
  }
  regex.lastIndex = 0;
  return { ok: true, regex };
}

interface TextRunSpan {
  readonly end: number;
  readonly leafIndex: number;
  readonly start: number;
}

export function replaceAcrossTextRun(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp,
  replacement: string,
  rootName: string,
  blockId: string | undefined,
  previews: WorkspaceRefactorMatchPreview[]
): {
  readonly matchCount: number;
  readonly nextLeaves: ReadonlyArray<Record<string, unknown>>;
} {
  let fullText = '';
  const spans: TextRunSpan[] = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    if (!leaf) continue;
    const start = fullText.length;
    fullText += leaf.text;
    spans.push({ end: fullText.length, leafIndex: i, start });
  }

  matcher.lastIndex = 0;
  const matches: Array<{
    readonly end: number;
    readonly matched: string;
    readonly start: number;
  }> = [];
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    matches.push({ end: m.index + m[0].length, matched: m[0], start: m.index });
  }

  if (matches.length === 0) {
    return { matchCount: 0, nextLeaves: leaves };
  }

  for (const hit of matches) {
    if (previews.length < MAX_PREVIEWS_PER_DOC) {
      const ctxStart = Math.max(0, hit.start - 24);
      const ctxEnd = Math.min(fullText.length, hit.end + 24);
      const beforeSnippet = fullText.slice(ctxStart, ctxEnd);
      const afterSnippet =
        fullText.slice(ctxStart, hit.start) +
        replacement +
        fullText.slice(hit.end, ctxEnd);
      previews.push({
        afterSnippet,
        beforeSnippet,
        ...(blockId ? { blockId } : {}),
        matchedText: hit.matched,
        rootName,
      });
    }
  }

  // Reconstruct leaves: for each match, the first touched leaf receives the
  // literal replacement string (preserving its marks); subsequent segments
  // inside the match range are trimmed cleanly.
  const nextTexts = leaves.map((leaf) => leaf.text);
  for (let mi = matches.length - 1; mi >= 0; mi -= 1) {
    const hit = matches[mi];
    if (!hit) continue;
    let placed = false;
    for (const span of spans) {
      if (span.end <= hit.start || span.start >= hit.end) continue;
      const localStart = Math.max(0, hit.start - span.start);
      const localEnd = Math.min(span.end - span.start, hit.end - span.start);
      const current = nextTexts[span.leafIndex];
      if (current === undefined) continue;
      const insert = placed ? '' : replacement;
      nextTexts[span.leafIndex] =
        current.slice(0, localStart) + insert + current.slice(localEnd);
      placed = true;
    }
  }

  const nextLeaves: Array<Record<string, unknown>> = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const text = nextTexts[i];
    if (!leaf || text === undefined) continue;
    if (text.length === 0 && leaves.length > 1) continue;
    nextLeaves.push({ ...leaf, text });
  }
  const firstLeaf = leaves[0];
  if (nextLeaves.length === 0 && firstLeaf) {
    nextLeaves.push({ ...firstLeaf, text: '' });
  }

  return { matchCount: matches.length, nextLeaves };
}

export function countTextRunMatches(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp
): number {
  let fullText = '';
  for (const leaf of leaves) {
    fullText += leaf.text;
  }
  matcher.lastIndex = 0;
  let count = 0;
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    count += 1;
  }
  return count;
}
