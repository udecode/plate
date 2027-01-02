import type { TextLeaf } from './document';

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
const SNIPPET_CONTEXT = 24;

/** Why a pattern is refused, mostly because a small text could keep it busy for very long. */
const UNSAFE_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /\\[1-9]|\\k</,
    'Backreferences are not allowed in workspace refactor regexes.',
  ],
  [
    /\(\?<[=!]/,
    'Lookbehind assertions are not allowed in workspace refactor regexes.',
  ],
  [
    // Such as `(a+)+`, `(a*)*`, `(a{1,5})+` or `([a-z]+)+`.
    /\([^()]*[+*?}][^()]*\)\s*[+*?{]/,
    'Nested quantifiers are rejected to prevent catastrophic backtracking.',
  ],
];

export function compileSafeRefactorMatcher({
  allowRegex,
  caseSensitive,
  find,
  regex: isRegex,
  wholeWord,
}: WorkspaceRefactorQuery):
  | Readonly<{ ok: true; regex: RegExp }>
  | Readonly<{ error: string; ok: false }> {
  const refuse = (error: string) => ({ error, ok: false }) as const;
  if (typeof find !== 'string' || !find) {
    return refuse('Find query must be a non-empty string.');
  }
  if (find.length > MAX_PATTERN_LENGTH) {
    return refuse(`Find query exceeds ${MAX_PATTERN_LENGTH} characters.`);
  }
  if (isRegex && allowRegex === false) {
    return refuse(
      'Regular expression refactors are disabled by server policy.'
    );
  }
  const unsafe = UNSAFE_PATTERNS.find(([pattern]) => pattern.test(find));
  if (isRegex && unsafe) return refuse(unsafe[1]);

  const source = isRegex
    ? find
    : find.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const words = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  try {
    const regex = new RegExp(
      wholeWord ? words : source,
      caseSensitive ? 'gu' : 'giu'
    );
    if (''.search(regex) < 0) return { ok: true, regex };
    return refuse('Zero-width patterns are rejected in workspace refactors.');
  } catch {
    return refuse('Invalid regular expression syntax.');
  }
}

const findMatches = (text: string, matcher: RegExp) =>
  [...text.matchAll(matcher)].flatMap(({ 0: matched, index: start }) =>
    matched ? { end: start + matched.length, matched, start } : []
  );
const joinTexts = (leaves: readonly TextLeaf[]): string =>
  leaves.map(({ text }) => text).join('');
export const countTextRunMatches = (
  leaves: readonly TextLeaf[],
  matcher: RegExp
): number => findMatches(joinTexts(leaves), matcher).length;

/** Replaces matches in leaves that stand side by side. The leaf where a match starts gets the new text with its marks. */
export function replaceAcrossTextRun(
  leaves: readonly TextLeaf[],
  matcher: RegExp,
  replacement: string,
  rootName: string,
  blockId: string | undefined,
  previews: WorkspaceRefactorMatchPreview[]
): { readonly matchCount: number; readonly nextLeaves: readonly TextLeaf[] } {
  const fullText = joinTexts(leaves);
  const matches = findMatches(fullText, matcher);
  if (matches.length === 0) return { matchCount: 0, nextLeaves: leaves };

  const room = MAX_PREVIEWS_PER_DOC - previews.length;
  for (const { end, matched, start } of matches.slice(0, room)) {
    const before = fullText.slice(Math.max(0, start - SNIPPET_CONTEXT), start);
    const after = fullText.slice(end, end + SNIPPET_CONTEXT);
    previews.push({
      afterSnippet: before + replacement + after,
      beforeSnippet: before + matched + after,
      ...(blockId ? { blockId } : {}),
      matchedText: matched,
      rootName,
    });
  }

  let leafEnd = 0;
  const nextLeaves = leaves.map((leaf) => {
    const leafStart = leafEnd;
    leafEnd += leaf.text.length;
    let text = '';
    let at = leafStart;
    for (const { end, start } of matches) {
      if (end <= leafStart || start >= leafEnd) continue;
      text += fullText.slice(at, Math.max(at, start));
      if (start >= leafStart) text += replacement;
      at = Math.min(end, leafEnd);
    }
    return { ...leaf, text: text + fullText.slice(at, leafEnd) };
  });
  const kept = nextLeaves.filter(({ text }) => text);
  return {
    matchCount: matches.length,
    nextLeaves: kept.length > 0 ? kept : nextLeaves.slice(0, 1),
  };
}
