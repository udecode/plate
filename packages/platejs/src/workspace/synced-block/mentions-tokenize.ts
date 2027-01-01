import { isRecord } from '../../internal/engine-kit';
import { compact } from './fields';
import { SYNCED_COMPONENT_STATE_TYPE } from './graph';

const MENTION_STOPWORDS = new Set([
  'a',
  'about',
  'after',
  'all',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'before',
  'but',
  'by',
  'can',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'how',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'must',
  'no',
  'not',
  'of',
  'on',
  'once',
  'or',
  'our',
  'over',
  'per',
  'so',
  'that',
  'the',
  'their',
  'this',
  'to',
  'under',
  'via',
  'was',
  'we',
  'were',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'you',
  'your',
]);

export const DEFAULT_SKIP_MENTION_TYPES = new Set([
  'code_block',
  'codeBlock',
  SYNCED_COMPONENT_STATE_TYPE,
]);

const LINK_CONTAINER_TYPES = new Set(['a', 'link', 'mention', 'reference']);

const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z0-9_]/.test(ch);

/** Takes off the ending of a word that has three more letters, so that "stories" and "story" are the same. */
const stemMentionToken = (word: string): string =>
  word
    .replace(/'s$/, '')
    .replace(/(?<=.{3})(?:ies|ing|ed|es|(?<!s)s)$/, (ending) =>
      ending === 'ies' ? 'y' : ''
    );

const isKeyword = (word: string): boolean =>
  word.length >= 2 && !MENTION_STOPWORDS.has(word);

export type TokenSpan = Readonly<{
  end: number;
  raw: string;
  start: number;
  stem: string;
}>;

export const tokenizeWithSpans = (text: string): TokenSpan[] =>
  [...text.matchAll(/[A-Za-z0-9][A-Za-z0-9'-]*/g)].flatMap((match) => {
    const start = match.index;
    const [raw] = match;
    const word = raw.toLowerCase();
    const stem = stemMentionToken(word);
    return isKeyword(word) && isKeyword(stem)
      ? [{ end: start + raw.length, raw, start, stem }]
      : [];
  });

export type PlainSegment = Readonly<{
  end: number;
  start: number;
  text: string;
}>;

export type ExtractedMentionBlock = Readonly<{
  blockId?: string;
  blockPath: readonly number[];
  fullText: string;
  plainSegments: readonly PlainSegment[];
  rootKey?: string;
}>;

const typeOf = (node: Record<string, unknown>): string =>
  typeof node.type === 'string' ? node.type : '';

const hasUrl = ({ url }: Record<string, unknown>): boolean =>
  typeof url === 'string' && url.length > 0;

/** The text of a block, and the parts of it that no link has yet. */
function readInlineText(nodes: readonly unknown[]) {
  const plainSegments: PlainSegment[] = [];
  let fullText = '';
  const visit = (children: readonly unknown[], isLinked: boolean): void => {
    for (const child of children) {
      if (!isRecord(child)) continue;
      const { text } = child;
      if (typeof text === 'string') {
        const start = fullText.length;
        fullText += text;
        if (isLinked || hasUrl(child) || !text) continue;
        const last = plainSegments.at(-1);
        const isNext = last?.end === start;
        if (isNext) plainSegments.pop();
        plainSegments.push({
          end: fullText.length,
          start: isNext ? last.start : start,
          text: isNext ? last.text + text : text,
        });
      } else if (Array.isArray(child.children)) {
        const isLink = LINK_CONTAINER_TYPES.has(typeOf(child)) || hasUrl(child);
        visit(child.children, isLinked || isLink);
      }
    }
  };
  visit(nodes, false);
  return { fullText, plainSegments };
}

/** The blocks that have text of their own, at any depth. */
export const readMentionBlocks = (
  nodes: readonly unknown[],
  skipTypes: ReadonlySet<string>,
  rootKey?: string,
  parentPath: readonly number[] = []
): ExtractedMentionBlock[] =>
  nodes.flatMap((node, index) => {
    if (!isRecord(node) || !Array.isArray(node.children)) return [];
    if (skipTypes.has(typeOf(node))) return [];
    const blockPath = [...parentPath, index];
    const hasBlocks = node.children.some(
      (child) =>
        isRecord(child) &&
        typeof child.type === 'string' &&
        !LINK_CONTAINER_TYPES.has(child.type) &&
        Array.isArray(child.children)
    );
    if (hasBlocks) {
      return readMentionBlocks(node.children, skipTypes, rootKey, blockPath);
    }
    const { fullText, plainSegments } = readInlineText(node.children);
    if (plainSegments.length === 0 || !fullText.trim()) return [];
    const blockId =
      typeof node.id === 'string' && node.id ? node.id : undefined;
    return [compact({ blockId, blockPath, fullText, plainSegments, rootKey })];
  });

export const extractSnippet = (
  text: string,
  start: number,
  end: number
): string => {
  const from = Math.max(0, start - 42);
  const to = end + 42;
  const snippet = text.slice(from, to).trim();
  return `${from > 0 ? '...' : ''}${snippet}${to < text.length ? '...' : ''}`;
};

export type TextMatch = Readonly<{
  end: number;
  matchedText: string;
  start: number;
}>;

export const findPhraseOccurrences = (
  segment: PlainSegment,
  phrase: string
): TextMatch[] => {
  const needle = phrase.trim().toLowerCase();
  if (phrase.trim().length < 3) return [];
  const { text } = segment;
  const lowerText = text.toLowerCase();
  const hits: TextMatch[] = [];
  for (
    let from = lowerText.indexOf(needle);
    from !== -1;
    from = lowerText.indexOf(needle, from + needle.length)
  ) {
    const to = from + needle.length;
    if (isWordChar(text[from - 1]) || isWordChar(text[to])) continue;
    hits.push({
      end: segment.start + to,
      matchedText: text.slice(from, to),
      start: segment.start + from,
    });
  }
  return hits;
};

/** How many words in a row can be about a target. */
const WINDOW_SIZE = 8;

export type SemanticMatch = TextMatch &
  Readonly<{ matchedTerms: readonly string[]; score: number }>;

/** Finds the words close together that have the most in common with a target. */
export const findBestSemanticWindow = (
  { start: offset, text }: PlainSegment,
  tokens: readonly TokenSpan[],
  stems: ReadonlySet<string>,
  keywordStems: ReadonlySet<string>,
  stemWeights: ReadonlyMap<string, number>,
  minScore: number
): SemanticMatch | null => {
  let best: SemanticMatch | null = null;
  for (const [index, first] of tokens.entries()) {
    if (!stems.has(first.stem)) continue;
    const terms = new Map<string, string>();
    const windowEnd = Math.min(tokens.length, index + WINDOW_SIZE);
    let last = index;
    let weight = 0;
    for (let at = index; at < windowEnd; at += 1) {
      const { raw, stem } = tokens[at];
      if (!stems.has(stem)) continue;
      last = at;
      if (terms.has(stem)) continue;
      terms.set(stem, raw);
      weight += stemWeights.get(stem) ?? 1;
    }
    const isLongKeyword = keywordStems.has(first.stem) && first.raw.length >= 6;
    if (terms.size < 2 && !isLongKeyword) continue;

    const coverage = Math.min(1, terms.size / Math.min(4, stems.size));
    const density = terms.size / (last - index + 1);
    const rawScore =
      0.42 +
      0.24 * coverage +
      0.14 * density +
      0.06 * Math.min(1, weight / 3.2);
    const score = Math.round(Math.min(0.86, rawScore) * 100) / 100;
    if (score < minScore || (best && score <= best.score)) continue;
    const { end } = tokens[last];
    best = {
      end: offset + end,
      matchedTerms: [...terms.values()]
        .slice(0, 3)
        .map((term) => term.toLowerCase()),
      matchedText: text.slice(first.start, end),
      score,
      start: offset + first.start,
    };
  }
  return best && best.matchedText.length >= 3 ? best : null;
};
