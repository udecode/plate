import { diffTokens, type TokenChange } from '../../core/word-diff';

/** Single equal, inserted, or deleted run of words between two revisions. */
export type WordDiffSpan = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

type StreamedWordDiff = Readonly<{
  complete: boolean;
  spans: readonly WordDiffSpan[];
  totalWords: number;
  visibleWordCount: number;
}>;

/** Counts whitespace-delimited words in a streamed or completed rewrite string. */
export const countArtifactWords = (text: string): number =>
  text.match(/\S+/g)?.length ?? 0;

function toSpans(
  chunks: ReadonlyArray<readonly [WordDiffSpan['kind'], string]>
) {
  const spans: Array<{ kind: WordDiffSpan['kind']; text: string }> = [];
  for (const [kind, text] of chunks) {
    const last = spans.at(-1);
    if (last?.kind === kind) last.text += text;
    else if (text) spans.push({ kind, text });
  }
  return spans;
}

/** Joins edits with only whitespace between them, so that a replaced phrase reads as one, and leaves out what its two sides share at the end. */
function joinPhrases(before: string[], after: string[]) {
  const phrases: TokenChange[] = [];
  for (const edit of diffTokens(before, after)) {
    const last = phrases.at(-1);
    if (last && !before.slice(last.to, edit.from).join('').trim()) {
      last.to = edit.to;
      last.newTo = edit.newTo;
    } else {
      phrases.push({ ...edit });
    }
  }
  for (const phrase of phrases) {
    while (
      phrase.to > phrase.from &&
      phrase.newTo > phrase.newFrom &&
      before[phrase.to - 1] === after[phrase.newTo - 1]
    ) {
      phrase.to -= 1;
      phrase.newTo -= 1;
    }
  }
  return phrases;
}

/** Shows a rewrite that keeps few words as one replacement, not as scattered words. */
function joinRewrite(edits: TokenChange[], before: string[], after: string[]) {
  const first = edits[0];
  const last = edits.at(-1);
  if (edits.length < 2 || !last) return edits;
  const words = (tokens: string[]) => countArtifactWords(tokens.join(''));
  const total = words(before);
  const newTotal = words(after);
  let deleted = 0;
  for (const { from, to } of edits) deleted += words(before.slice(from, to));
  const kept = total - deleted;
  const ratio = kept / Math.max(total, newTotal);
  const isRewrite = ratio < 0.4 || (edits.length > 2 && ratio < 0.55);
  if (deleted < 3 || newTotal - kept < 3 || !isRewrite) return edits;
  const isWhole =
    words(before.slice(0, first.from)) <= 2 &&
    words(before.slice(last.to)) <= 2;
  return isWhole
    ? [{ from: 0, newFrom: 0, newTo: after.length, to: before.length }]
    : [{ ...last, from: first.from, newFrom: first.newFrom }];
}

/** Moves whitespace that both sides share out of the front of an edit, so that a wrapped line never starts with a stray space. */
function trimEdits(spans: Array<{ kind: WordDiffSpan['kind']; text: string }>) {
  for (const [i, span] of spans.entries()) {
    const previous = spans[i - 1];
    const next = spans[i + 1];
    const space = /^\s+/.exec(span.text)?.[0];
    if (!space || !next?.text.startsWith(space)) continue;
    if (previous?.kind !== 'equal' || span.kind === 'equal') continue;
    if (/\s$/.test(previous.text)) continue;
    previous.text += space;
    span.text = span.text.slice(space.length);
    if (next.kind === 'equal') span.text += space;
    next.text = next.text.slice(space.length);
  }
  return spans.filter(({ text }) => text);
}

/** Compares two texts word by word. Whitespace belongs to the diff, so the spans rebuild both texts. */
export function diffWords(
  beforeText: string,
  afterText: string
): readonly WordDiffSpan[] {
  if (beforeText === afterText) return toSpans([['equal', beforeText]]);
  const before = beforeText.match(/\S+|\s+/g) ?? [];
  const after = afterText.match(/\S+|\s+/g) ?? [];
  const edits = joinPhrases(before, after);
  const chunks: Array<readonly [WordDiffSpan['kind'], string]> = [];
  let at = 0;
  for (const edit of joinRewrite(edits, before, after)) {
    chunks.push(
      ['equal', before.slice(at, edit.from).join('')],
      ['delete', before.slice(edit.from, edit.to).join('')],
      ['insert', after.slice(edit.newFrom, edit.newTo).join('')]
    );
    at = edit.to;
  }
  chunks.push(['equal', before.slice(at).join('')]);
  return trimEdits(toSpans(chunks));
}

/**
 * Shows the first words of a rewrite inside its final diff. Only the insertions
 * grow while words arrive, so nothing that the reader has seen moves.
 */
export function computeStreamedWordDiff(
  beforeText: string,
  afterText: string,
  revealedWords = Number.POSITIVE_INFINITY
): StreamedWordDiff {
  const spans = diffWords(beforeText, afterText);
  const totalWords = countArtifactWords(afterText);
  const visibleWordCount =
    revealedWords > 0 ? Math.min(totalWords, Math.floor(revealedWords)) : 0;
  if (visibleWordCount >= totalWords) {
    return { complete: true, spans, totalWords, visibleWordCount: totalWords };
  }

  let left = visibleWordCount;
  const visible = spans.map(({ kind, text }, i) => {
    if (kind === 'delete') return [kind, text] as const;
    const next = spans.slice(i + 1).find((span) => span.kind !== 'delete');
    // A word keeps its space where the text that follows starts with none.
    const words = [
      ...text.matchAll(/^\S/.test(next?.text ?? '') ? /\S+\s*/g : /\S+/g),
    ];
    const last = left > 0 ? words[left - 1] : undefined;
    const isShown =
      kind === 'equal' || (words.length > 0 && left > words.length);
    const end = last ? last.index + last[0].length : 0;
    left = Math.max(0, left - words.length);
    return [kind, isShown ? text : text.slice(0, end)] as const;
  });
  return {
    complete: false,
    spans: toSpans(visible),
    totalWords,
    visibleWordCount,
  };
}
