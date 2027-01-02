import {
  type EditorState,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  type Point,
  span,
} from '../../core';
import { diffTokens } from '../../core/word-diff';
import type { InkCopy, InkLine, InkPassageWord } from '../types';

type Schema = EditorState['schema'];
export const INK_VOID = '\uFFFC';
export type InkText = Readonly<{ text: string; voids?: string }>;
const UNSPACED =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
const DIFF_TOKEN = new RegExp(
  `\\s+|${INK_VOID}|[${UNSPACED}]|[^\\s${INK_VOID}\\p{P}\\p{S}${UNSPACED}]+|[\\p{P}\\p{S}]`,
  'gu'
);
export const SEGMENTED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const pairTokens = (a: string[], b: string[]) => {
  const pairs = new Map<number, number>();
  let at = 0;
  let pair = 0;
  for (const { from, newTo, to } of [
    ...diffTokens(a, b),
    { from: a.length, newTo: 0, to: 0 },
  ]) {
    for (; at < from; at += 1, pair += 1) pairs.set(at, pair);
    at = to;
    pair = newTo;
  }
  return pairs;
};

/**
 * Where each saved character stands in the live text, or -1. A token counts
 * only when the shortest edits from both ends agree on it, so text that could
 * pair two ways pairs neither way.
 */
const buildTextMap = (saved: string, live: string): Int32Array => {
  const a = Array.from(saved.matchAll(DIFF_TOKEN));
  const b = Array.from(live.matchAll(DIFF_TOKEN));
  const [from, to] = [a, b].map((all) => all.map(([text]) => text));
  const forward = pairTokens(from, to);
  const backward = pairTokens(from.toReversed(), to.toReversed());
  const map = new Int32Array(saved.length).fill(-1);
  for (const [at, pair] of forward) {
    if (backward.get(a.length - 1 - at) !== b.length - 1 - pair) continue;
    for (let char = 0; char < from[at].length; char += 1) {
      map[a[at].index + char] = b[pair].index + char;
    }
  }
  return map;
};
const textMaps = new WeakMap<InkCopy, WeakMap<InkText, Int32Array>>();
export const mapCopyText = (copy: InkCopy, now: InkText): Int32Array => {
  const maps = textMaps.get(copy) ?? new WeakMap<InkText, Int32Array>();
  const map = maps.get(now) ?? buildTextMap(copy.text, now.text);
  textMaps.set(copy, maps.set(now, map));
  return map;
};
export const mapSpan = (
  map: Int32Array,
  start: number,
  end: number
): number | undefined => {
  if (end <= start || !(map[start] >= 0)) return undefined;
  for (let at = start + 1; at < end; at += 1) {
    if (map[at] !== map[at - 1] + 1) return undefined;
  }
  return map[start];
};
/** Two words from the first letter that differs. */
const restOf = (a: string, b: string): readonly [string, string] => {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return [a.slice(at), b.slice(at)];
};
const isSwap = (a: string, b: string) =>
  a.length > 1 && a.slice(0, 2) === b.charAt(1) + b.charAt(0);
const isWithin = (a: string, b: string, edits: number): boolean => {
  const [x, y] = restOf(a, b);
  if (x === y || edits === 0) return x === y;
  return (
    isWithin(x.slice(1), y, edits - 1) ||
    isWithin(x, y.slice(1), edits - 1) ||
    isWithin(x.slice(1), y.slice(1), edits - 1) ||
    (isSwap(x, y) && isWithin(x.slice(2), y.slice(2), edits - 1))
  );
};
const TYPO_WORD = /^[^\s\p{Nd}\uFFFC]{3,64}$/u;
export const isTypoEdit = (saved: string, live: string): boolean => {
  if (!TYPO_WORD.test(saved) || !TYPO_WORD.test(live)) return false;
  const [a, b] = [saved.toLowerCase(), live.toLowerCase()];
  const shorter = Math.min(a.length, b.length);
  const [x, y] = restOf(a, b);
  const isSwapped = isSwap(x, y) && x.slice(2) === y.slice(2);
  if (a === b || shorter === 3) return a === b || isSwapped;
  if (x.length === a.length) return false;
  // One other letter makes another word of a short one: "hired" and "fired".
  if (shorter < 6 && a.length === b.length) return isSwapped;
  return (
    isWithin(a, b, 1) || (shorter >= 8 && a[1] === b[1] && isWithin(a, b, 2))
  );
};

// cyrb53's mixing (public domain, bryc).
export const digest = (text: string) => {
  let h1 = 0xde_ad_be_ef;
  let h2 = 0x41_c6_ce_57;
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2_654_435_761);
    h2 = Math.imul(h2 ^ code, 1_597_334_677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2_246_822_507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3_266_489_909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2_246_822_507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3_266_489_909);
  return [h2, h1]
    .map((half) => (half >>> 0).toString(16).padStart(8, '0'))
    .join('');
};
const sortedKeys = (_: string, value: unknown) =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
      )
    : value;
// A new size, place or caption leaves the media under a mark the same.
const BLOCK_LAYOUT_KEYS = new Set(
  'align alt authored caption children height id initialHeight initialWidth lineHeight margin naturalHeight naturalWidth textAlign title width wrap wrapMargin'.split(
    ' '
  )
);
const INLINE_SKIP_KEYS = new Set(['authored', 'children', 'id']);
const contentJson = (element: ElementNode, skip: ReadonlySet<string>) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(element).filter(([key]) => !skip.has(key))
    ),
    sortedKeys
  );
const isInlineNode = (schema: Schema, node: NodeJSON): boolean =>
  !isElementNode(node) || Boolean(schema.nodes[node.type]?.inline);
const isVoidNode = (schema: Schema, node: NodeJSON): boolean =>
  isElementNode(node) && Boolean(schema.nodes[node.type]?.void);
export const isVoidBlock = (schema: Schema, node: NodeJSON): boolean =>
  !isInlineNode(schema, node) && isVoidNode(schema, node);
export const isTextBlock = (schema: Schema, node: NodeJSON): boolean =>
  isElementNode(node) &&
  !isInlineNode(schema, node) &&
  !isVoidNode(schema, node) &&
  node.children.every((child) => isInlineNode(schema, child));
const textsBySchema = new WeakMap<Schema, WeakMap<NodeJSON, InkText>>();
export const inkText = (schema: Schema, block: NodeJSON): InkText => {
  const texts = textsBySchema.get(schema) ?? new WeakMap<NodeJSON, InkText>();
  let read = texts.get(block);
  if (read) return read;
  if (isElementNode(block) && isVoidBlock(schema, block)) {
    read = { text: '', voids: digest(contentJson(block, BLOCK_LAYOUT_KEYS)) };
  } else {
    const voids: string[] = [];
    let slot = 0;
    const walk = (node: NodeJSON): string => {
      if (isTextNode(node)) {
        slot += node.text.split(INK_VOID).length - 1;
        return node.text;
      }
      if (node !== block && isVoidNode(schema, node)) {
        voids.push(`[${slot},${contentJson(node, INLINE_SKIP_KEYS)}]`);
        slot += 1;
        return INK_VOID;
      }
      return node.children.map(walk).join('');
    };
    const text = walk(block);
    read = {
      text,
      ...(voids.length > 0 && { voids: digest(`[${voids.join(',')}]`) }),
    };
  }
  textsBySchema.set(schema, texts.set(block, read));
  return read;
};
/** Characters of a text that stand side by side in the document, from `pos` on. A void is one character. */
export type InkStretch = Readonly<{
  node: NodeJSON;
  pos: number;
  start: number;
  text: string;
}>;
/** Reads the text between two places, with the place of each stretch of it. */
export const readStretches = (
  { doc, schema }: Pick<EditorState, 'doc' | 'schema'>,
  from: number,
  to: number,
  root?: string
): readonly InkStretch[] => {
  const found: InkStretch[] = [];
  if (from >= to) return found;
  const nodes: Iterator<readonly [NodeKey, Point, NodeJSON], unknown, boolean> =
    doc.nodes(span(from, to, root))[Symbol.iterator]();
  let start = 0;
  for (let step = nodes.next(); !step.done;) {
    const [, { pos: at }, node] = step.value;
    const isVoid = isVoidNode(schema, node);
    const pos = Math.max(at, from);
    const text = isVoid
      ? INK_VOID
      : isTextNode(node)
        ? node.text.slice(pos - at, to - at)
        : '';
    if (text) found.push({ node, pos, start, text });
    start += text.length;
    step = nodes.next(isVoid);
  }
  return found;
};
export const holdsText = (copy: InkText, now: InkText) =>
  now.text === copy.text && now.voids === copy.voids;
export const lineStart = (lines: readonly InkLine[], index: number) =>
  lines[Math.min(index, lines.length) - 1]?.end ?? 0;
export const lineOf = (lines: readonly InkLine[], offset: number) => {
  const index = lines.findIndex((line) => offset < line.end);
  return index === -1 ? Math.max(0, lines.length - 1) : index;
};
export const gapAround = (text: string, offset: number) => {
  let start = offset;
  let end = offset;
  while (start > 0 && /\s/.test(text[start - 1])) start -= 1;
  while (end < text.length && /\s/.test(text[end])) end += 1;
  return [start, end] as const;
};
const INK_RUNS = new RegExp(
  `[^\\s${INK_VOID}\\u2014\\u2013/]+|[\\u2014\\u2013/]|${INK_VOID}`,
  'gu'
);
const segmenters: Partial<Record<'grapheme' | 'word', Intl.Segmenter>> = {};
export const segmentsOf = (text: string, granularity: 'grapheme' | 'word') =>
  (segmenters[granularity] ??= new Intl.Segmenter('und', {
    granularity,
  })).segment(text);
let lastWords: Readonly<{
  text: string;
  words: ReadonlyArray<readonly [start: number, end: number]>;
}> = { text: '', words: [] };
export const inkWords = (text: string) => {
  if (lastWords.text === text) return lastWords.words;
  const words: Array<readonly [start: number, end: number]> = [];
  for (const { 0: run, index } of text.matchAll(INK_RUNS)) {
    if (!SEGMENTED_SCRIPT.test(run)) {
      words.push([index, index + run.length]);
      continue;
    }
    for (const { index: at, isWordLike, segment } of segmentsOf(run, 'word')) {
      const start = index + at;
      const last = words.at(-1);
      if (!isWordLike && last && last[0] >= index) {
        words[words.length - 1] = [last[0], start + segment.length];
      } else {
        words.push([start, start + segment.length]);
      }
    }
  }
  lastWords = { text, words };
  return words;
};
export const inkPassageWords = (
  text: string,
  base: number
): readonly InkPassageWord[] =>
  [...segmentsOf(text, 'word')].flatMap(({ index, segment }) =>
    segment.trim()
      ? [{ end: base + index + segment.length, start: base + index }]
      : []
  );
