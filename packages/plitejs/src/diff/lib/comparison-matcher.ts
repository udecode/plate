import { DiffMatchPatch, DiffOp } from 'diff-match-patch-ts';

import { jsonEqual } from '../../core/change/json';
import { storedElementIdOf } from '../../core/stored-element-id';
import {
  comparisonTextPoint,
  comparisonTextRuns,
  comparisonTextSpans,
  nodeTextMarksChanged,
  type ComparisonDocumentIndex,
  type ComparisonIndexNode,
} from './comparison-index';
import {
  assertComparisonActive,
  COMPARISON_WORD,
  mergeGroups,
  spanKey,
  stableStringify,
  uniqueSpans,
  yieldComparisonWork,
} from './comparison-internal';
import type {
  ComparedChange,
  ComparisonCorrespondence,
  ComparisonDiagnostic,
  ComparisonEffect,
  ComparisonSpan,
} from './comparison-types';

type PrimaryRelation = Readonly<{
  after: readonly number[];
  before: readonly number[];
  kind: 'join' | 'many' | 'match' | 'split';
}>;

type CopyRelation = Readonly<{
  after: number;
  before: number;
}>;

type NodePair = Readonly<{
  after: number;
  before: number;
  exact: boolean;
}>;

type Candidate = Readonly<{
  after: number;
  before: number;
  score: number;
}>;

type EffectInput = ComparisonEffect extends infer TEffect
  ? TEffect extends ComparisonEffect
    ? Omit<TEffect, 'id'>
    : never
  : never;

export type ComparisonMatchResult = Readonly<{
  candidateEdges: number;
  changes: readonly ComparedChange[];
  diagnostics: readonly ComparisonDiagnostic[];
  matchedPairs: ReadonlyArray<readonly [number, number]>;
  localAlignmentCells: number;
  visibleEquivalent: boolean;
}>;

const CANDIDATES_PER_NODE = 24;
const DIRECT_CANDIDATES_PER_NODE = 8;
const MAX_CANDIDATE_EDGES = 100_000;
const MAX_APPROXIMATE_WINDOW_WORK = 24_000;
const MAX_DIRECT_WINDOW_DISAMBIGUATIONS = 128;
const MAX_WINDOW = 4;
const YIELD_INTERVAL = 4096;

const MAX_TOKEN_CODE = 0xff_ff;
const TEXT_TOKEN = new RegExp(
  String.raw`${COMPARISON_WORD.source}|\s+|.`,
  'gsu'
);

const dmp = new DiffMatchPatch();

dmp.Diff_Timeout = 0.2;

const compareNodeOrder = (
  left: ComparisonIndexNode,
  right: ComparisonIndexNode
) => {
  const rootOrder = (left.root ?? '').localeCompare(right.root ?? '');

  if (rootOrder !== 0) return rootOrder;
  for (
    let index = 0;
    index < Math.min(left.path.length, right.path.length);
    index += 1
  ) {
    const difference = left.path[index] - right.path[index];

    if (difference !== 0) return difference;
  }

  return left.path.length - right.path.length;
};

const nodeKey = (node: ComparisonIndexNode) =>
  `${node.root ?? ''}:${stableStringify(node.path)}`;

const pairKey = (before: number, after: number) => `${before}:${after}`;

const lastPathIndex = (node: ComparisonIndexNode) => node.path.at(-1) ?? 0;

const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter('und', { granularity: 'grapheme' })
    : null;

const LIST_ENUM_PREFIX =
  /^\s*(?:\(\d{1,3}\)|\d{1,3}[.)]|\([a-zA-Z]\)|(?:i{1,3}|iv|vi{0,3}|ix|x|[a-zA-Z])[.)])\s+(?![a-zA-Z]\.)/u;

const stripListPrefix = (text: string) => {
  const match = LIST_ENUM_PREFIX.exec(text);

  if (!match) return text;
  const rest = text.slice(match[0].length);

  return rest.trim().length > 0 ? rest : text;
};

const semanticTokensFromSegments = (segments: readonly string[]) => {
  const tokens = new Set<string>();
  const normalizedSegments = segments.map(stripListPrefix);

  for (const segment of normalizedSegments) {
    if (segment.length === 0) continue;
    const lower = segment.toLocaleLowerCase('und');

    for (const match of lower.matchAll(/[\p{L}\p{N}]+|[^\s]/gu)) {
      const token = match[0];

      tokens.add(`w:${token}`);
      if (tokens.size >= 96) break;
    }
    if (tokens.size >= 96) break;
  }
  for (const segment of normalizedSegments) {
    if (segment.length === 0) continue;
    const compact = segment.toLocaleLowerCase('und').replaceAll(/\s/gu, '');
    const characters = graphemeSegmenter
      ? Array.from(
          graphemeSegmenter.segment(compact),
          ({ segment: char }) => char
        )
      : Array.from(compact);

    for (let index = 0; index + 2 < characters.length; index += 2) {
      tokens.add(`g:${characters.slice(index, index + 3).join('')}`);
      if (tokens.size >= 128) break;
    }
    if (tokens.size >= 128) break;
  }

  return tokens;
};

const semanticTokens = (text: string) => semanticTokensFromSegments([text]);

const nodeSemanticTokens = (
  node: ComparisonIndexNode,
  index: ComparisonDocumentIndex
) => semanticTokensFromSegments(wordSegments(node, index));

const shortTextSimilarity = (left: string, right: string) => {
  const a = left.trim().toLocaleLowerCase('und');
  const b = right.trim().toLocaleLowerCase('und');

  if (
    a.length === 0 ||
    b.length === 0 ||
    Math.min(a.length, b.length) > 4 ||
    Math.max(a.length, b.length) > 8
  ) {
    return 0;
  }
  const limit = Math.min(a.length, b.length);
  let prefix = 0;

  while (prefix < limit && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;

  while (
    suffix < limit - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return (2 * (prefix + suffix)) / (a.length + b.length);
};

const textSimilarityFromTokens = (
  beforeText: string,
  afterText: string,
  beforeTokens: ReadonlySet<string>,
  afterTokens: ReadonlySet<string>
) => {
  const similarity = semanticSimilarity(beforeTokens, afterTokens);
  const length =
    beforeText.length === 0 && afterText.length === 0
      ? 1
      : Math.min(beforeText.length, afterText.length) /
        Math.max(beforeText.length, afterText.length, 1);

  return similarity * 0.75 + length * 0.25;
};

const textSimilarity = (beforeText: string, afterText: string) =>
  textSimilarityFromTokens(
    beforeText,
    afterText,
    semanticTokens(beforeText),
    semanticTokens(afterText)
  );

const setSimilarity = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
) => {
  if (left.size === 0 && right.size === 0) return 1;
  let intersection = 0;

  for (const value of left) {
    if (right.has(value)) intersection += 1;
  }

  return (2 * intersection) / (left.size + right.size);
};

const semanticSimilarity = (
  left: ReadonlySet<string>,
  right: ReadonlySet<string>
) => {
  const select = (values: ReadonlySet<string>, prefix: string) =>
    new Set([...values].filter((value) => value.startsWith(prefix)));
  const leftWords = select(left, 'w:');
  const rightWords = select(right, 'w:');
  const leftGrams = select(left, 'g:');
  const rightGrams = select(right, 'g:');

  return Math.max(
    setSimilarity(left, right),
    leftWords.size > 0 && rightWords.size > 0
      ? setSimilarity(leftWords, rightWords)
      : 0,
    leftGrams.size > 0 && rightGrams.size > 0
      ? setSimilarity(leftGrams, rightGrams)
      : 0
  );
};

const createTokenNodeIndex = (
  nodeIndexes: readonly number[],
  index: ComparisonDocumentIndex
) => {
  const result = new Map<string, number[]>();

  for (const nodeIndex of nodeIndexes) {
    const tokens = nodeSemanticTokens(index.nodes[nodeIndex], index);

    for (const token of tokens) {
      const values = result.get(token) ?? [];

      if (values.length < CANDIDATES_PER_NODE) values.push(nodeIndex);
      result.set(token, values);
    }
  }

  return result;
};

const boundedMatchingWindow = (
  text: string,
  siblingIndexes: readonly number[],
  positionByIndex: ReadonlyMap<number, number>,
  tokenNodes: ReadonlyMap<string, readonly number[]>,
  index: ComparisonDocumentIndex,
  matched: ReadonlySet<number>
) => {
  const candidates = new Map<string, readonly number[]>();

  for (const token of semanticTokens(text)) {
    for (const anchor of tokenNodes.get(token) ?? []) {
      const position = positionByIndex.get(anchor);

      if (position === undefined) continue;
      for (let size = 2; size <= MAX_WINDOW; size += 1) {
        for (let offset = 0; offset < size; offset += 1) {
          const start = position - offset;
          const window = siblingIndexes.slice(start, start + size);

          if (
            start < 0 ||
            window.length !== size ||
            window.some(
              (nodeIndex) =>
                matched.has(nodeIndex) ||
                index.nodes[nodeIndex].text.length === 0
            )
          ) {
            continue;
          }
          candidates.set(`${start}:${size}`, window);
          if (candidates.size >= CANDIDATES_PER_NODE) break;
        }
        if (candidates.size >= CANDIDATES_PER_NODE) break;
      }
      if (candidates.size >= CANDIDATES_PER_NODE) break;
    }
    if (candidates.size >= CANDIDATES_PER_NODE) break;
  }

  const ranked = [...candidates.values()]
    .map((window) => ({
      score: textSimilarity(
        text,
        window.map((nodeIndex) => index.nodes[nodeIndex].text).join('')
      ),
      window,
    }))
    .toSorted((left, right) => right.score - left.score);

  return Object.freeze({
    score: ranked[0]?.score ?? 0,
    window: ranked[0]?.score >= 0.62 ? ranked[0].window : undefined,
    work: candidates.size,
  });
};

const propertySimilarity = (
  before: ComparisonIndexNode,
  after: ComparisonIndexNode
) => {
  if (jsonEqual(before.properties, after.properties)) return 1;
  const beforeKeys = new Set(Object.keys(before.properties));
  const afterKeys = new Set(Object.keys(after.properties));

  return setSimilarity(beforeKeys, afterKeys);
};

const compatibleVoidKind = (
  before: ComparisonIndexNode,
  after: ComparisonIndexNode
) =>
  before.void === after.void &&
  (!before.void ||
    (before.inline && after.inline) ||
    before.type === after.type);

const candidateScore = (
  before: ComparisonIndexNode,
  after: ComparisonIndexNode,
  beforeTokens: ReadonlySet<string>,
  afterTokens: ReadonlySet<string>
) => {
  if (before.blockContainer !== after.blockContainer) return 0;
  if (!compatibleVoidKind(before, after)) return 0;
  const beforeText = stripListPrefix(before.text);
  const afterText = stripListPrefix(after.text);
  const text = Math.max(
    semanticSimilarity(beforeTokens, afterTokens),
    shortTextSimilarity(beforeText, afterText)
  );
  const length =
    beforeText.length === 0 && afterText.length === 0
      ? 1
      : Math.min(beforeText.length, afterText.length) /
        Math.max(beforeText.length, afterText.length, 1);
  const properties = propertySimilarity(before, after);
  const type = before.type === after.type ? 1 : 0;
  const structure =
    before.structure?.kind === after.structure?.kind &&
    before.structure !== null &&
    after.structure !== null
      ? 1
      : 0;
  const position = nodeKey(before) === nodeKey(after) ? 1 : 0;

  if (
    text < 0.24 &&
    !(
      beforeText.length === 0 &&
      afterText.length === 0 &&
      properties === 1 &&
      type === 1
    )
  ) {
    return 0;
  }

  return (
    text * 0.58 +
    length * 0.14 +
    properties * 0.1 +
    type * 0.12 +
    structure * 0.05 +
    position * 0.06
  );
};

const longestIncreasingPairKeys = (
  pairs: readonly NodePair[],
  after: ComparisonDocumentIndex
) => {
  type Sequence = Readonly<{
    exact: number;
    length: number;
    pairIndex: number;
  }>;

  const positions = pairs
    .map((pair) => lastPathIndex(after.nodes[pair.after]))
    .toSorted((left, right) => left - right)
    .filter(
      (value, index, values) => index === 0 || value !== values[index - 1]
    );
  const positionByValue = new Map(
    positions.map((value, index) => [value, index + 1])
  );
  const tree = new Array<Sequence | undefined>(positions.length + 1);
  const previous = new Array<number>(pairs.length).fill(-1);
  const better = (left: Sequence | undefined, right: Sequence | undefined) => {
    if (!left) return right;
    if (!right) return left;

    return right.length > left.length ||
      (right.length === left.length && right.exact > left.exact) ||
      (right.length === left.length &&
        right.exact === left.exact &&
        right.pairIndex < left.pairIndex)
      ? right
      : left;
  };
  const query = (position: number) => {
    let result: Sequence | undefined;

    for (let cursor = position; cursor > 0; cursor -= cursor & -cursor) {
      result = better(result, tree[cursor]);
    }

    return result;
  };
  const update = (position: number, value: Sequence) => {
    for (
      let cursor = position;
      cursor < tree.length;
      cursor += cursor & -cursor
    ) {
      tree[cursor] = better(tree[cursor], value);
    }
  };

  pairs.forEach((pair, pairIndex) => {
    const value = lastPathIndex(after.nodes[pair.after]);
    const position = positionByValue.get(value);

    if (position === undefined) {
      throw new Error('Comparison placement coordinate is missing.');
    }
    const prior = query(position - 1);
    const sequence: Sequence = {
      exact: (prior?.exact ?? 0) + (pair.exact ? 1 : 0),
      length: (prior?.length ?? 0) + 1,
      pairIndex,
    };

    previous[pairIndex] = prior?.pairIndex ?? -1;
    update(position, sequence);
  });

  const result = new Set<string>();
  let cursor = query(positions.length)?.pairIndex ?? -1;

  while (cursor >= 0) {
    const pair = pairs[cursor];

    result.add(pairKey(pair.before, pair.after));
    cursor = previous[cursor];
  }

  return result;
};

const matchedParent = (
  pair: NodePair,
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  byBefore: ReadonlyMap<number, NodePair>
) => {
  const beforeNode = before.nodes[pair.before];
  const afterNode = after.nodes[pair.after];

  if (beforeNode.parentIndex === null || afterNode.parentIndex === null) {
    return beforeNode.parentIndex === afterNode.parentIndex;
  }

  return byBefore.get(beforeNode.parentIndex)?.after === afterNode.parentIndex;
};

const placementPairs = (
  pairs: readonly NodePair[],
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex
) => {
  const byBefore = new Map(pairs.map((pair) => [pair.before, pair]));
  const stable = new Set<string>();
  const siblings = new Map<string, NodePair[]>();

  for (const pair of pairs) {
    const beforeNode = before.nodes[pair.before];
    const afterNode = after.nodes[pair.after];

    if (
      beforeNode.root !== afterNode.root ||
      !matchedParent(pair, before, after, byBefore)
    ) {
      continue;
    }
    const key = `${beforeNode.root ?? ''}:${beforeNode.parentIndex ?? 'root'}:${afterNode.parentIndex ?? 'root'}`;
    const values = siblings.get(key) ?? [];

    values.push(pair);
    siblings.set(key, values);
  }

  for (const values of siblings.values()) {
    const ordered = values.toSorted(
      (left, right) =>
        lastPathIndex(before.nodes[left.before]) -
        lastPathIndex(before.nodes[right.before])
    );

    for (const key of longestIncreasingPairKeys(ordered, after)) {
      stable.add(key);
    }
  }

  return new Set(
    pairs.flatMap((pair) => {
      const beforeNode = before.nodes[pair.before];
      const afterNode = after.nodes[pair.after];
      const key = pairKey(pair.before, pair.after);

      return beforeNode.root !== afterNode.root ||
        !matchedParent(pair, before, after, byBefore) ||
        !stable.has(key)
        ? [key]
        : [];
    })
  );
};

const hasMovedMatchedAncestor = (
  pair: NodePair,
  moved: ReadonlySet<string>,
  before: ComparisonDocumentIndex,
  byBefore: ReadonlyMap<number, NodePair>
) => {
  let parent = before.nodes[pair.before].parentIndex;

  while (parent !== null) {
    const parentPair = byBefore.get(parent);

    if (!parentPair) return false;
    if (moved.has(pairKey(parentPair.before, parentPair.after))) return true;
    parent = before.nodes[parent].parentIndex;
  }

  return false;
};

const semanticDiff = (beforeText: string, afterText: string) => {
  const chunks = dmp.diff_main(beforeText, afterText);

  dmp.diff_cleanupSemantic(chunks);

  return chunks;
};

// Each distinct word, whitespace run or other character becomes one UTF-16
// code unit, so the diff never splits a word and its semantic cleanup folds a
// one-token gap, such as a space, between two rewritten words.
const wordDiff = (
  beforeSegments: readonly string[],
  afterSegments: readonly string[]
) => {
  const tokens: string[] = [];
  const codes = new Map<string, string>();
  const encode = (texts: readonly string[]) => {
    let encoded = '';

    for (const text of texts) {
      for (const [token] of text.matchAll(TEXT_TOKEN)) {
        let code = codes.get(token);

        if (code === undefined) {
          if (tokens.length > MAX_TOKEN_CODE) return null;
          code = String.fromCharCode(tokens.length);
          tokens.push(token);
          codes.set(token, code);
        }
        encoded += code;
      }
    }

    return encoded;
  };
  const beforeCodes = encode(beforeSegments);
  const afterCodes = encode(afterSegments);

  if (beforeCodes === null || afterCodes === null) {
    return semanticDiff(beforeSegments.join(''), afterSegments.join(''));
  }

  return semanticDiff(beforeCodes, afterCodes).map(([operation, codesText]) => {
    let text = '';

    for (let at = 0; at < codesText.length; at += 1) {
      text += tokens[codesText.charCodeAt(at)];
    }

    return [operation, text] as const;
  });
};

const segmentEdges = (texts: readonly string[]) => {
  const edges: number[] = [];
  let offset = 0;

  for (const text of texts.slice(0, -1)) {
    offset += text.length;
    edges.push(offset);
  }

  return edges;
};

const cutAtSegmentEdges = (
  edges: readonly [readonly number[], readonly number[]],
  [beforeFrom, beforeTo]: readonly [number, number],
  [afterFrom, afterTo]: readonly [number, number]
) => {
  const inside = (all: readonly number[], from: number, to: number) =>
    all.filter((edge) => edge > from && edge < to);
  let beforeCuts = inside(edges[0], beforeFrom, beforeTo);
  let afterCuts = inside(edges[1], afterFrom, afterTo);

  if (beforeFrom === beforeTo) beforeCuts = afterCuts.map(() => beforeFrom);
  if (afterFrom === afterTo) afterCuts = beforeCuts.map(() => afterFrom);
  if (beforeCuts.length !== afterCuts.length) {
    beforeCuts = [];
    afterCuts = [];
  }

  return {
    after: [afterFrom, ...afterCuts, afterTo],
    before: [beforeFrom, ...beforeCuts, beforeTo],
  };
};

const textDifferenceParts = (
  beforeSegments: readonly string[],
  afterSegments: readonly string[],
  beforeRange: (from: number, to: number) => readonly ComparisonSpan[],
  afterRange: (from: number, to: number) => readonly ComparisonSpan[],
  beforePoint: (offset: number) => ComparisonSpan,
  afterPoint: (offset: number) => ComparisonSpan
) => {
  const beforeAll = beforeSegments.join('');
  const afterAll = afterSegments.join('');

  if (beforeAll === afterAll) return [];
  const chunks = wordDiff(beforeSegments, afterSegments);
  const edges = [
    segmentEdges(beforeSegments),
    segmentEdges(afterSegments),
  ] as const;
  const differences: Array<{
    after: readonly ComparisonSpan[];
    afterText: string;
    before: readonly ComparisonSpan[];
    beforeText: string;
  }> = [];
  let beforeOffset = 0;
  let afterOffset = 0;
  let index = 0;

  while (index < chunks.length) {
    const [operation, text] = chunks[index];

    if (operation === DiffOp.Equal) {
      beforeOffset += text.length;
      afterOffset += text.length;
      index += 1;
      continue;
    }
    const beforeStart = beforeOffset;
    const afterStart = afterOffset;

    while (index < chunks.length && chunks[index][0] !== DiffOp.Equal) {
      const [innerOperation, innerText] = chunks[index];

      if (innerOperation === DiffOp.Delete) beforeOffset += innerText.length;
      else afterOffset += innerText.length;
      index += 1;
    }
    const bounds = cutAtSegmentEdges(
      edges,
      [beforeStart, beforeOffset],
      [afterStart, afterOffset]
    );

    for (let piece = 1; piece < bounds.before.length; piece += 1) {
      const [beforeFrom, beforeTo] = bounds.before.slice(piece - 1, piece + 1);
      const [afterFrom, afterTo] = bounds.after.slice(piece - 1, piece + 1);

      differences.push({
        after:
          afterFrom === afterTo
            ? [afterPoint(afterFrom)]
            : afterRange(afterFrom, afterTo),
        afterText: afterAll.slice(afterFrom, afterTo),
        before:
          beforeFrom === beforeTo
            ? [beforePoint(beforeFrom)]
            : beforeRange(beforeFrom, beforeTo),
        beforeText: beforeAll.slice(beforeFrom, beforeTo),
      });
    }
  }

  return differences;
};

const wordSegments = (
  node: ComparisonIndexNode,
  index: ComparisonDocumentIndex
): string[] => {
  if (node.kind === 'text' || node.inline) return [node.text];
  const segments: string[] = [];
  let afterText = false;

  for (const child of node.childIndexes.map((at) => index.nodes[at])) {
    if (child.kind === 'text' && afterText) {
      segments[segments.length - 1] += child.text;
    } else {
      segments.push(...wordSegments(child, index));
    }
    afterText = child.kind === 'text';
  }

  return segments;
};

const textDifferences = (
  before: ComparisonIndexNode,
  after: ComparisonIndexNode,
  beforeIndex: ComparisonDocumentIndex,
  afterIndex: ComparisonDocumentIndex
) =>
  textDifferenceParts(
    wordSegments(before, beforeIndex),
    wordSegments(after, afterIndex),
    (from, to) => comparisonTextSpans(before, from, to),
    (from, to) => comparisonTextSpans(after, from, to),
    (offset) => comparisonTextPoint(before, offset),
    (offset) => comparisonTextPoint(after, offset)
  );

const sequenceTextSpans = (
  nodes: readonly ComparisonIndexNode[],
  from: number,
  to: number
) => {
  let offset = 0;

  return Object.freeze(
    nodes.flatMap((node) => {
      const nodeFrom = offset;
      const nodeTo = nodeFrom + node.text.length;
      const overlapFrom = Math.max(from, nodeFrom);
      const overlapTo = Math.min(to, nodeTo);

      offset = nodeTo;

      return overlapFrom < overlapTo
        ? comparisonTextSpans(
            node,
            overlapFrom - nodeFrom,
            overlapTo - nodeFrom
          )
        : [];
    })
  );
};

const sequenceTextPoint = (
  nodes: readonly ComparisonIndexNode[],
  offset: number
) => {
  let from = 0;

  for (const node of nodes) {
    const to = from + node.text.length;

    if (offset < to) return comparisonTextPoint(node, offset - from);
    from = to;
  }
  const last = nodes.at(-1);

  if (!last) throw new Error('Comparison relation has no text owner.');

  return comparisonTextPoint(last, last.text.length);
};

const sequenceTextRuns = (nodes: readonly ComparisonIndexNode[]) => {
  const result: Array<
    Readonly<{ properties: Readonly<Record<string, unknown>>; text: string }>
  > = [];

  for (const node of nodes) {
    for (const run of comparisonTextRuns(node)) {
      const previous = result.at(-1);

      if (
        previous &&
        stableStringify(previous.properties) === stableStringify(run.properties)
      ) {
        result[result.length - 1] = Object.freeze({
          properties: previous.properties,
          text: previous.text + run.text,
        });
      } else {
        result.push(
          Object.freeze({ properties: run.properties, text: run.text })
        );
      }
    }
  }

  return Object.freeze(result);
};

const sequenceOwnProperties = (nodes: readonly ComparisonIndexNode[]) => {
  const result: Array<Readonly<Record<string, unknown>>> = [];

  for (const { properties } of nodes) {
    if (
      result.length === 0 ||
      stableStringify(result.at(-1)) !== stableStringify(properties)
    ) {
      result.push(properties);
    }
  }

  return Object.freeze(result);
};

const sequenceTextDifferences = (
  beforeNodes: readonly ComparisonIndexNode[],
  afterNodes: readonly ComparisonIndexNode[],
  beforeIndex: ComparisonDocumentIndex,
  afterIndex: ComparisonDocumentIndex
) =>
  textDifferenceParts(
    beforeNodes.flatMap((node) => wordSegments(node, beforeIndex)),
    afterNodes.flatMap((node) => wordSegments(node, afterIndex)),
    (from, to) => sequenceTextSpans(beforeNodes, from, to),
    (from, to) => sequenceTextSpans(afterNodes, from, to),
    (offset) => sequenceTextPoint(beforeNodes, offset),
    (offset) => sequenceTextPoint(afterNodes, offset)
  );

const childOrderChanged = (
  pair: NodePair,
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  byBefore: ReadonlyMap<number, NodePair>
) => {
  const beforeChildren = before.nodes[pair.before].childIndexes.filter(
    (index) => before.nodes[index].kind === 'element'
  );
  const afterChildren = after.nodes[pair.after].childIndexes.filter(
    (index) => after.nodes[index].kind === 'element'
  );
  const mapped = beforeChildren.flatMap((index) => {
    const child = byBefore.get(index);

    return child ? [child.after] : [];
  });

  return (
    mapped.length !== beforeChildren.length ||
    mapped.length !== afterChildren.length ||
    mapped.some((index, position) => index !== afterChildren[position])
  );
};

const changedMatchedElementDescendants = (
  pair: NodePair,
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  byBefore: ReadonlyMap<number, NodePair>
) => {
  const result: NodePair[] = [];
  const pending = [...before.nodes[pair.before].childIndexes];

  while (pending.length > 0) {
    const sourceIndex = pending.pop();

    if (sourceIndex === undefined) continue;
    const source = before.nodes[sourceIndex];

    pending.push(...source.childIndexes);
    if (source.kind !== 'element') continue;
    const targetPair = byBefore.get(sourceIndex);

    if (targetPair && source.text !== after.nodes[targetPair.after].text) {
      result.push(targetPair);
    }
  }

  return result;
};

const spanContains = (outer: ComparisonSpan, inner: ComparisonSpan) =>
  outer.root === inner.root && outer.from <= inner.from && outer.to >= inner.to;

const textDifferenceOwnedByDescendant = (
  difference: Readonly<{
    after: readonly ComparisonSpan[];
    before: readonly ComparisonSpan[];
  }>,
  descendants: readonly NodePair[],
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex
) =>
  descendants.some((descendant) => {
    const source = before.nodes[descendant.before].span;
    const target = after.nodes[descendant.after].span;

    return (
      difference.before.every((span) => spanContains(source, span)) &&
      difference.after.every((span) => spanContains(target, span))
    );
  });

const maximalUnmatched = (
  index: ComparisonDocumentIndex,
  matched: ReadonlySet<number>
) =>
  index.nodes.filter((node) => {
    if (node.kind !== 'element' || matched.has(node.index)) return false;

    return node.parentIndex === null || matched.has(node.parentIndex);
  });

const blockText = (
  index: ComparisonDocumentIndex,
  node: ComparisonIndexNode
): string =>
  node.blockContainer
    ? node.childIndexes
        .map((childIndex) => blockText(index, index.nodes[childIndex]))
        .join('\n')
    : node.text;

const ancestorsWithMatchedDescendants = (
  index: ComparisonDocumentIndex,
  matched: ReadonlySet<number>
) => {
  const result = new Set<number>();

  for (const matchedIndex of matched) {
    let parent = index.nodes[matchedIndex].parentIndex;

    while (parent !== null) {
      result.add(parent);
      parent = index.nodes[parent].parentIndex;
    }
  }

  return result;
};

const relationSpans = (
  indexes: readonly number[],
  source: ComparisonDocumentIndex
) => Object.freeze(indexes.map((index) => source.nodes[index].span));

const composeWrapperGroups = (changes: readonly ComparedChange[]) => {
  let result = [...changes];
  const wrappers = changes
    .flatMap((change) =>
      change.effects.flatMap((effect) =>
        effect.kind === 'wrapper' ? [{ change, effect }] : []
      )
    )
    .toSorted((left, right) => {
      const leftSpan =
        left.effect.action === 'add'
          ? left.effect.after[0]
          : left.effect.before[0];
      const rightSpan =
        right.effect.action === 'add'
          ? right.effect.after[0]
          : right.effect.before[0];

      return leftSpan.to - leftSpan.from - (rightSpan.to - rightSpan.from);
    });

  for (const { change: originalWrapper, effect } of wrappers) {
    const wrapperIndex = result.findIndex(
      ({ id }) => id === originalWrapper.id
    );

    if (wrapperIndex === -1) continue;
    const wrapperSpan =
      effect.action === 'add' ? effect.after[0] : effect.before[0];
    const nestedIndexes = result.flatMap((candidate, index) => {
      if (index === wrapperIndex) return [];
      const spans =
        effect.action === 'add' ? candidate.after : candidate.before;
      const nested = spans.some(
        (candidateSpan) =>
          candidateSpan.root === wrapperSpan.root &&
          candidateSpan.from >= wrapperSpan.from &&
          candidateSpan.to <= wrapperSpan.to
      );

      return nested ? [index] : [];
    });

    if (nestedIndexes.length === 0) continue;
    result = mergeGroups(result, [
      { members: [wrapperIndex, ...nestedIndexes], owner: wrapperIndex },
    ]);
  }

  return Object.freeze(result);
};

const logicalOutlineSpan = (
  index: ComparisonDocumentIndex,
  node: ComparisonIndexNode
) => {
  if (node.structure?.kind !== 'outline') return null;
  const siblings =
    node.parentIndex === null
      ? (index.roots.get(node.root)?.topLevelIndexes ?? [])
      : index.nodes[node.parentIndex].childIndexes;
  const position = siblings.indexOf(node.index);
  const levelValue = node.properties[node.structure.level.key];
  const level = typeof levelValue === 'number' ? levelValue : 1;
  const { from, root, to: nodeTo } = node;
  let to = nodeTo;

  for (let cursor = position + 1; cursor < siblings.length; cursor += 1) {
    const sibling = index.nodes[siblings[cursor]];

    if (sibling.structure?.kind === 'outline') {
      const siblingLevelValue = sibling.properties[sibling.structure.level.key];
      const siblingLevel =
        typeof siblingLevelValue === 'number' ? siblingLevelValue : 1;

      if (siblingLevel <= level) break;
    }
    const { to: siblingTo } = sibling;

    to = siblingTo;
  }

  return Object.freeze({ from, root, to });
};

const spanWithin = (span: ComparisonSpan, container: ComparisonSpan) =>
  span.root === container.root &&
  span.from >= container.from &&
  span.to <= container.to;

const composeLogicalGroups = (
  changes: readonly ComparedChange[],
  pairs: readonly NodePair[],
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex
) => {
  let result = [...changes];
  const logicalPairs = pairs.filter((pair) => {
    const source = before.nodes[pair.before];
    const target = after.nodes[pair.after];

    return (
      (source.structure?.kind === 'outline' &&
        target.structure?.kind === 'outline') ||
      (source.structure?.kind === 'grid' &&
        source.structure.role === 'row' &&
        target.structure?.kind === 'grid' &&
        target.structure.role === 'row')
    );
  });

  for (const pair of logicalPairs) {
    const source = before.nodes[pair.before];
    const target = after.nodes[pair.after];
    const sourceSpan =
      source.structure?.kind === 'outline'
        ? logicalOutlineSpan(before, source)
        : source.span;
    const targetSpan =
      target.structure?.kind === 'outline'
        ? logicalOutlineSpan(after, target)
        : target.span;

    if (!sourceSpan || !targetSpan) continue;
    const indexes = result.flatMap((change, index) => {
      const beforeContained =
        change.before.length === 0 ||
        change.before.every((span) => spanWithin(span, sourceSpan));
      const afterContained =
        change.after.length === 0 ||
        change.after.every((span) => spanWithin(span, targetSpan));

      return beforeContained && afterContained ? [index] : [];
    });

    if (indexes.length < 2) continue;
    const ownerIndex =
      indexes.find((index) =>
        result[index].effects.some(({ kind }) => kind === 'move')
      ) ?? -1;
    if (ownerIndex === -1) continue;
    result = mergeGroups(result, [{ members: indexes, owner: ownerIndex }]);
  }

  return Object.freeze(result);
};

const setMemberOf = (
  index: ComparisonDocumentIndex,
  node: ComparisonIndexNode
) => {
  const root = index.roots.get(node.root);

  return root?.structure?.kind === 'set'
    ? (root.topLevelIndexes[node.path[0]] ?? null)
    : null;
};

const pairSetMembers = (
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  matchedBefore: ReadonlySet<number>,
  matchedAfter: ReadonlySet<number>
) => {
  const result: Array<Readonly<{ after: number; before: number }>> = [];

  for (const [root, beforeRoot] of before.roots) {
    const afterRoot = after.roots.get(root);

    if (
      beforeRoot.structure?.kind !== 'set' ||
      afterRoot?.structure?.kind !== 'set'
    ) {
      continue;
    }
    const sources = beforeRoot.topLevelIndexes.filter(
      (index) => !matchedBefore.has(index)
    );
    const targets = afterRoot.topLevelIndexes.filter(
      (index) => !matchedAfter.has(index)
    );
    const sameAt = (source: number, target: number) =>
      before.nodes[sources[source]].exactHash ===
      after.nodes[targets[target]].exactHash;
    let prefix = 0;
    let suffix = 0;

    while (
      prefix < Math.min(sources.length, targets.length) &&
      sameAt(prefix, prefix)
    ) {
      prefix += 1;
    }
    while (
      suffix < Math.min(sources.length, targets.length) - prefix &&
      sameAt(sources.length - 1 - suffix, targets.length - 1 - suffix)
    ) {
      suffix += 1;
    }
    const fromStart = Math.min(sources.length, targets.length) - suffix;

    for (let position = 0; position < fromStart; position += 1) {
      result.push({ after: targets[position], before: sources[position] });
    }
    for (let fromEnd = 1; fromEnd <= suffix; fromEnd += 1) {
      result.push({
        after: targets[targets.length - fromEnd],
        before: sources[sources.length - fromEnd],
      });
    }
  }

  return result;
};

const membersHolding = (
  index: ComparisonDocumentIndex,
  members: Iterable<number>
) => {
  const byRoot = new Map<ComparisonSpan['root'], number[]>();

  for (const member of members) {
    const { root } = index.nodes[member].span;
    const list = byRoot.get(root) ?? [];

    list.push(member);
    byRoot.set(root, list);
  }
  for (const list of byRoot.values()) {
    list.sort(
      (left, right) =>
        index.nodes[left].span.from - index.nodes[right].span.from
    );
  }

  return (span: ComparisonSpan) => {
    const list = byRoot.get(span.root) ?? [];
    let low = 0;
    let high = list.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (index.nodes[list[middle]].span.from <= span.from) low = middle + 1;
      else high = middle;
    }
    const holding: number[] = [];

    for (
      let at = low - 1;
      at >= 0 && index.nodes[list[at]].span.to >= span.from;
      at -= 1
    ) {
      if (spanWithin(span, index.nodes[list[at]].span)) holding.push(list[at]);
    }

    return holding;
  };
};

const composeSetMemberGroups = (
  changes: readonly ComparedChange[],
  members: ReadonlyMap<number, number>,
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex
) => {
  const sourcesHolding = membersHolding(before, members.keys());
  const targetsHolding = membersHolding(after, members.values());
  const sourcesOf = new Map<number, number[]>();

  for (const [source, target] of members) {
    sourcesOf.set(target, [...(sourcesOf.get(target) ?? []), source]);
  }
  const buckets = new Map<number, number[]>();

  changes.forEach((change, index) => {
    const [firstBefore] = change.before;
    const [firstAfter] = change.after;
    const sources = firstBefore
      ? sourcesHolding(firstBefore)
      : firstAfter
        ? targetsHolding(firstAfter).flatMap(
            (target) => sourcesOf.get(target) ?? []
          )
        : [...members.keys()];

    for (const source of sources) {
      const target = members.get(source);

      if (
        target !== undefined &&
        change.before.every((span) =>
          spanWithin(span, before.nodes[source].span)
        ) &&
        change.after.every((span) => spanWithin(span, after.nodes[target].span))
      ) {
        const bucket = buckets.get(source) ?? [];

        bucket.push(index);
        buckets.set(source, bucket);
      }
    }
  });
  const merges = [...members.keys()].flatMap((source) => {
    const indexes = buckets.get(source) ?? [];

    return indexes.length < 2 ? [] : [{ members: indexes, owner: indexes[0] }];
  });

  return merges.length === 0
    ? changes
    : Object.freeze(mergeGroups(changes, merges));
};

type GridCellSlot = Readonly<{
  cellIndex: number;
  col: number;
  colSpan: number;
  rowSpan: number;
  spanning: boolean;
}>;

const isGridRole = (node: ComparisonIndexNode, role: 'cell' | 'grid' | 'row') =>
  node.structure?.kind === 'grid' && node.structure.role === role;

const readGridSpan = (node: ComparisonIndexNode, key: string | null) => {
  if (!key) return 1;
  const raw = node.properties[key];

  return typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;
};

const buildVirtualTableGrid = (
  table: ComparisonIndexNode,
  index: ComparisonDocumentIndex
) => {
  const rows = table.childIndexes.filter((childIndex) =>
    isGridRole(index.nodes[childIndex], 'row')
  );
  const occupied = new Set<string>();
  const slotsByRow = new Map<number, Map<number, GridCellSlot>>();
  let maxCol = 0;

  for (let rowAt = 0; rowAt < rows.length; rowAt += 1) {
    const rowIndex = rows[rowAt];
    const rowNode = index.nodes[rowIndex];
    const cells = rowNode.childIndexes.filter((childIndex) =>
      isGridRole(index.nodes[childIndex], 'cell')
    );
    const rowSlots = new Map<number, GridCellSlot>();
    let col = 0;

    for (const cellIndex of cells) {
      while (occupied.has(`${rowAt}:${col}`)) col += 1;
      const cell = index.nodes[cellIndex];
      const cellStructure =
        cell.structure?.kind === 'grid' ? cell.structure : null;
      const colSpan = readGridSpan(
        cell,
        cellStructure?.columnSpan?.key ?? null
      );
      const rowSpan = readGridSpan(cell, cellStructure?.rowSpan?.key ?? null);
      const slot: GridCellSlot = Object.freeze({
        cellIndex,
        col,
        colSpan,
        rowSpan,
        spanning: colSpan > 1 || rowSpan > 1,
      });

      rowSlots.set(col, slot);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied.add(`${rowAt + dr}:${col + dc}`);
        }
      }
      col += colSpan;
      if (col > maxCol) maxCol = col;
    }
    slotsByRow.set(rowIndex, rowSlots);
  }

  return Object.freeze({ maxCol, rows, slotsByRow });
};

const gridRowCellSimilarity = (
  beforeRow: ComparisonIndexNode,
  afterRow: ComparisonIndexNode,
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  tokenCacheBefore: Map<number, ReadonlySet<string>>,
  tokenCacheAfter: Map<number, ReadonlySet<string>>
) => {
  const beforeCells = beforeRow.childIndexes
    .map((childIndex) => before.nodes[childIndex])
    .filter((child) => isGridRole(child, 'cell'));
  const afterCells = afterRow.childIndexes
    .map((childIndex) => after.nodes[childIndex])
    .filter((child) => isGridRole(child, 'cell'));
  const maxCells = Math.max(beforeCells.length, afterCells.length);

  if (maxCells === 0) return 0;
  const cachedTokens = (
    cache: Map<number, ReadonlySet<string>>,
    node: ComparisonIndexNode,
    doc: ComparisonDocumentIndex
  ) => {
    let tokens = cache.get(node.index);

    if (!tokens) {
      tokens = nodeSemanticTokens(node, doc);
      cache.set(node.index, tokens);
    }

    return tokens;
  };
  const cellEdges: Array<{ a: number; b: number; score: number }> = [];

  for (let b = 0; b < beforeCells.length; b += 1) {
    const bCell = beforeCells[b];
    const bText = stripListPrefix(bCell.text);

    for (let a = 0; a < afterCells.length; a += 1) {
      const aCell = afterCells[a];
      const aText = stripListPrefix(aCell.text);
      let score = 0;

      if (bText.length > 0 && bText === aText) {
        score = 1;
      } else if (bText.length > 0 && aText.length > 0) {
        score = Math.max(
          semanticSimilarity(
            cachedTokens(tokenCacheBefore, bCell, before),
            cachedTokens(tokenCacheAfter, aCell, after)
          ),
          shortTextSimilarity(bText, aText)
        );
      }
      if (score >= 0.4) cellEdges.push({ a, b, score });
    }
  }
  cellEdges.sort((left, right) => right.score - left.score);
  const usedBefore = new Set<number>();
  const usedAfter = new Set<number>();
  let total = 0;

  for (const edge of cellEdges) {
    if (usedBefore.has(edge.b) || usedAfter.has(edge.a)) continue;
    usedBefore.add(edge.b);
    usedAfter.add(edge.a);
    total += edge.score;
  }

  return total / maxCells;
};

export const matchComparison = async (
  before: ComparisonDocumentIndex,
  after: ComparisonDocumentIndex,
  comparisonId: string,
  options: Readonly<{
    authoritativeIds?: boolean;
    createdRoots: ReadonlySet<string>;
    deletedRoots: ReadonlySet<string>;
    signal?: AbortSignal;
  }>
): Promise<ComparisonMatchResult> => {
  const {
    authoritativeIds = false,
    createdRoots,
    deletedRoots,
    signal,
  } = options;
  const beforeElements = before.nodes.filter(
    ({ kind, root }) => kind === 'element' && !deletedRoots.has(root ?? '')
  );
  const afterElements = after.nodes.filter(
    ({ kind, root }) => kind === 'element' && !createdRoots.has(root ?? '')
  );
  const exactBefore = new Map<string, ComparisonIndexNode[]>();
  const exactAfter = new Map<string, ComparisonIndexNode[]>();
  const pairs: NodePair[] = [];
  const matchedBefore = new Set<number>();
  const matchedAfter = new Set<number>();
  const structuralRelations: PrimaryRelation[] = [];
  const diagnostics: ComparisonDiagnostic[] = [];
  let ambiguous = false;
  let exhausted = false;
  let work = 0;
  let candidateEdges = 0;
  let directWindowDisambiguations = 0;
  let localAlignmentCells = 0;
  const recordPair = (
    source: ComparisonIndexNode,
    target: ComparisonIndexNode,
    exact = true
  ) => {
    pairs.push(
      Object.freeze({
        after: target.index,
        before: source.index,
        exact,
      })
    );
    matchedBefore.add(source.index);
    matchedAfter.add(target.index);
  };
  let memberPairs = new Map<number, number>();

  if (authoritativeIds) {
    const uniqueById = (elements: readonly ComparisonIndexNode[]) => {
      const byId = new Map<string, ComparisonIndexNode | null>();

      for (const element of elements) {
        const elementId = storedElementIdOf(element.node);

        if (!elementId) continue;
        byId.set(elementId, byId.has(elementId) ? null : element);
      }

      return byId;
    };
    const beforeById = uniqueById(beforeElements);
    const afterById = uniqueById(afterElements);

    for (const [elementId, source] of beforeById) {
      if (!source) continue;
      const target = afterById.get(elementId);

      if (!target || source.inline !== target.inline) continue;
      recordPair(source, target, source.exactHash === target.exactHash);
    }

    memberPairs = new Map(
      pairs.flatMap((pair) =>
        setMemberOf(before, before.nodes[pair.before]) === pair.before &&
        setMemberOf(after, after.nodes[pair.after]) === pair.after
          ? [[pair.before, pair.after] as const]
          : []
      )
    );
  } else {
    for (const member of pairSetMembers(
      before,
      after,
      matchedBefore,
      matchedAfter
    )) {
      const source = before.nodes[member.before];
      const target = after.nodes[member.after];

      recordPair(source, target, source.exactHash === target.exactHash);
    }

    memberPairs = new Map(
      pairs.flatMap((pair) =>
        setMemberOf(before, before.nodes[pair.before]) === pair.before &&
        setMemberOf(after, after.nodes[pair.after]) === pair.after
          ? [[pair.before, pair.after] as const]
          : []
      )
    );
    // Inside a set, a node matches only inside the member paired with its own;
    // an unpaired member's nodes get a scope no target has.
    const beforeScope = (node: ComparisonIndexNode) => {
      const member = setMemberOf(before, node);

      if (member === null) return null;
      const target = memberPairs.get(member);

      return target === undefined ? `removed:${member}` : `${target}`;
    };
    const afterScope = (node: ComparisonIndexNode) => {
      const member = setMemberOf(after, node);

      return member === null ? null : `${member}`;
    };
    const sameScope = (
      source: ComparisonIndexNode,
      target: ComparisonIndexNode
    ) => beforeScope(source) === afterScope(target);
    const scopedKey = (scope: string | null, key: string) =>
      scope === null ? key : `${scope}\u0000${key}`;

    for (const node of beforeElements) {
      const key = scopedKey(beforeScope(node), node.exactHash);
      const values = exactBefore.get(key) ?? [];

      values.push(node);
      exactBefore.set(key, values);
    }
    for (const node of afterElements) {
      const key = scopedKey(afterScope(node), node.exactHash);
      const values = exactAfter.get(key) ?? [];

      values.push(node);
      exactAfter.set(key, values);
    }

    const deferredDuplicateCells: Array<
      Readonly<{
        sources: readonly ComparisonIndexNode[];
        targets: readonly ComparisonIndexNode[];
      }>
    > = [];

    for (const [hash, beforeBucket] of exactBefore) {
      const afterBucket = exactAfter.get(hash);

      if (!afterBucket) continue;
      if (
        beforeBucket.length === 1 &&
        afterBucket.length === 1 &&
        beforeBucket[0].canonical === afterBucket[0].canonical &&
        !matchedBefore.has(beforeBucket[0].index) &&
        !matchedAfter.has(afterBucket[0].index)
      ) {
        recordPair(beforeBucket[0], afterBucket[0]);
        continue;
      }
      const byCanonicalBefore = Map.groupBy(
        beforeBucket,
        ({ canonical }) => canonical
      );
      const byCanonicalAfter = Map.groupBy(
        afterBucket,
        ({ canonical }) => canonical
      );

      for (const [canonical, sourceNodes] of byCanonicalBefore) {
        const targetNodes = byCanonicalAfter.get(canonical);

        if (!targetNodes) continue;
        const availableSources = sourceNodes.filter(
          ({ index }) => !matchedBefore.has(index)
        );
        const availableTargets = targetNodes.filter(
          ({ index }) => !matchedAfter.has(index)
        );
        const duplicate =
          availableSources.length > 1 || availableTargets.length > 1;

        if (availableSources.length === 1 && availableTargets.length === 1) {
          recordPair(availableSources[0], availableTargets[0]);
          continue;
        }
        if (
          duplicate &&
          availableSources.length > 0 &&
          availableTargets.length > 0 &&
          availableSources.every((node) => isGridRole(node, 'cell')) &&
          availableTargets.every((node) => isGridRole(node, 'cell'))
        ) {
          deferredDuplicateCells.push({
            sources: availableSources,
            targets: availableTargets,
          });
          continue;
        }
        const sortedSources = availableSources.toSorted(compareNodeOrder);
        const sortedTargets = availableTargets.toSorted(compareNodeOrder);
        const targetByPath = new Map(
          sortedTargets.map((target) => [nodeKey(target), target])
        );
        const usedTargets = new Set<number>();
        const remainingSources: ComparisonIndexNode[] = [];

        for (const source of sortedSources) {
          const target = targetByPath.get(nodeKey(source));

          if (target && !usedTargets.has(target.index)) {
            recordPair(source, target);
            usedTargets.add(target.index);
          } else {
            remainingSources.push(source);
          }
        }
        const remainingTargets = sortedTargets.filter(
          (target) => !usedTargets.has(target.index)
        );

        for (
          let index = 0;
          index < Math.min(remainingSources.length, remainingTargets.length);
          index += 1
        ) {
          recordPair(remainingSources[index], remainingTargets[index]);
        }
        ambiguous ||=
          duplicate &&
          Math.min(availableSources.length, availableTargets.length) > 0;
      }
    }

    let matchedGridParent = true;

    while (matchedGridParent) {
      matchedGridParent = false;
      const pairByBefore = new Map(pairs.map((pair) => [pair.before, pair]));
      const sources = beforeElements
        .filter(
          (node) =>
            !matchedBefore.has(node.index) && node.structure?.kind === 'grid'
        )
        .toSorted((left, right) => right.path.length - left.path.length);

      for (const source of sources) {
        const sourceStructure = source.structure;

        if (sourceStructure?.kind !== 'grid') continue;
        const counts = new Map<number, number>();

        for (const childIndex of source.childIndexes) {
          const childPair = pairByBefore.get(childIndex);

          if (!childPair) continue;
          const targetParent = after.nodes[childPair.after].parentIndex;

          if (targetParent !== null) {
            counts.set(targetParent, (counts.get(targetParent) ?? 0) + 1);
          }
        }
        const candidates = [...counts.entries()]
          .filter(([targetIndex, count]) => {
            const target = after.nodes[targetIndex];
            const targetStructure = target.structure;
            const sourceChildren = source.childIndexes.filter(
              (index) => before.nodes[index].kind === 'element'
            ).length;
            const targetChildren = target.childIndexes.filter(
              (index) => after.nodes[index].kind === 'element'
            ).length;

            return (
              !matchedAfter.has(targetIndex) &&
              target.type === source.type &&
              targetStructure?.kind === 'grid' &&
              targetStructure.role === sourceStructure.role &&
              count * 2 >= Math.min(sourceChildren, targetChildren)
            );
          })
          .toSorted(
            (left, right) =>
              right[1] - left[1] ||
              compareNodeOrder(after.nodes[left[0]], after.nodes[right[0]])
          );

        if (!candidates[0] || candidates[0][1] === candidates[1]?.[1]) continue;
        recordPair(source, after.nodes[candidates[0][0]], false);
        matchedGridParent = true;
      }
    }

    // Pair remaining unmatched tables by scope + content similarity, then run
    // column-order-invariant row pairing and virtual-grid column alignment.
    {
      const unmatchedBeforeTables = beforeElements.filter(
        (node) => !matchedBefore.has(node.index) && isGridRole(node, 'grid')
      );
      const unmatchedAfterTables = afterElements.filter(
        (node) => !matchedAfter.has(node.index) && isGridRole(node, 'grid')
      );

      if (
        unmatchedBeforeTables.length > 0 &&
        unmatchedAfterTables.length > 0 &&
        unmatchedBeforeTables.length * unmatchedAfterTables.length <= 256
      ) {
        const tableEdges: Array<{
          after: ComparisonIndexNode;
          before: ComparisonIndexNode;
          score: number;
        }> = [];

        for (const bTable of unmatchedBeforeTables) {
          const bTokens = nodeSemanticTokens(bTable, before);

          for (const aTable of unmatchedAfterTables) {
            if (!sameScope(bTable, aTable) || bTable.type !== aTable.type) {
              continue;
            }
            localAlignmentCells += 1;
            const score = candidateScore(
              bTable,
              aTable,
              bTokens,
              nodeSemanticTokens(aTable, after)
            );

            if (score >= 0.45) {
              tableEdges.push({ after: aTable, before: bTable, score });
            }
          }
        }
        tableEdges.sort(
          (left, right) =>
            right.score - left.score ||
            compareNodeOrder(left.before, right.before) ||
            compareNodeOrder(left.after, right.after)
        );
        for (const edge of tableEdges) {
          if (
            matchedBefore.has(edge.before.index) ||
            matchedAfter.has(edge.after.index)
          ) {
            continue;
          }
          recordPair(edge.before, edge.after, false);
        }
      }

      const tokenCacheBefore = new Map<number, ReadonlySet<string>>();
      const tokenCacheAfter = new Map<number, ReadonlySet<string>>();
      const cachedTokens = (
        cache: Map<number, ReadonlySet<string>>,
        node: ComparisonIndexNode,
        doc: ComparisonDocumentIndex
      ) => {
        let tokens = cache.get(node.index);

        if (!tokens) {
          tokens = nodeSemanticTokens(node, doc);
          cache.set(node.index, tokens);
        }

        return tokens;
      };
      const matchedTablePairs = pairs.filter(
        (pair) =>
          isGridRole(before.nodes[pair.before], 'grid') &&
          isGridRole(after.nodes[pair.after], 'grid')
      );

      for (const tablePair of matchedTablePairs) {
        const beforeTable = before.nodes[tablePair.before];
        const afterTable = after.nodes[tablePair.after];
        const beforeGrid = buildVirtualTableGrid(beforeTable, before);
        const afterGrid = buildVirtualTableGrid(afterTable, after);
        const unmatchedBeforeRows = beforeGrid.rows.filter(
          (rowIndex) => !matchedBefore.has(rowIndex)
        );
        const unmatchedAfterRows = afterGrid.rows.filter(
          (rowIndex) => !matchedAfter.has(rowIndex)
        );

        if (
          unmatchedBeforeRows.length > 0 &&
          unmatchedAfterRows.length > 0 &&
          unmatchedBeforeRows.length * unmatchedAfterRows.length <= 4096
        ) {
          const beforeRowPos = new Map(
            beforeGrid.rows.map((rowIndex, at) => [rowIndex, at])
          );
          const afterRowPos = new Map(
            afterGrid.rows.map((rowIndex, at) => [rowIndex, at])
          );
          const rowEdges: Array<{
            after: number;
            before: number;
            score: number;
          }> = [];

          for (const bRowIndex of unmatchedBeforeRows) {
            const bRow = before.nodes[bRowIndex];

            for (const aRowIndex of unmatchedAfterRows) {
              const aRow = after.nodes[aRowIndex];

              if (bRow.type !== aRow.type) continue;
              localAlignmentCells += 1;
              const sim = gridRowCellSimilarity(
                bRow,
                aRow,
                before,
                after,
                tokenCacheBefore,
                tokenCacheAfter
              );
              const samePos =
                beforeRowPos.get(bRowIndex) === afterRowPos.get(aRowIndex)
                  ? 0.02
                  : 0;

              if (sim >= 0.45) {
                rowEdges.push({
                  after: aRowIndex,
                  before: bRowIndex,
                  score: sim + samePos,
                });
              }
            }
          }
          rowEdges.sort(
            (left, right) =>
              right.score - left.score ||
              compareNodeOrder(
                before.nodes[left.before],
                before.nodes[right.before]
              ) ||
              compareNodeOrder(
                after.nodes[left.after],
                after.nodes[right.after]
              )
          );
          for (const edge of rowEdges) {
            if (
              matchedBefore.has(edge.before) ||
              matchedAfter.has(edge.after)
            ) {
              continue;
            }
            recordPair(
              before.nodes[edge.before],
              after.nodes[edge.after],
              false
            );
          }
        }

        const pairByBeforeNow = new Map(
          pairs.map((pair) => [pair.before, pair])
        );
        const matchedRowPairs: Array<readonly [number, number]> = [];

        for (const bRowIndex of beforeGrid.rows) {
          const rowPair = pairByBeforeNow.get(bRowIndex);

          if (rowPair && afterGrid.slotsByRow.has(rowPair.after)) {
            matchedRowPairs.push([bRowIndex, rowPair.after]);
          }
        }

        if (
          matchedRowPairs.length === 0 ||
          beforeGrid.maxCol === 0 ||
          afterGrid.maxCol === 0 ||
          beforeGrid.maxCol > 32 ||
          afterGrid.maxCol > 32
        ) {
          continue;
        }

        const colEdges: Array<{
          afterCol: number;
          beforeCol: number;
          score: number;
        }> = [];

        for (let bc = 0; bc < beforeGrid.maxCol; bc += 1) {
          for (let ac = 0; ac < afterGrid.maxCol; ac += 1) {
            let score = 0;

            for (const [bRowIndex, aRowIndex] of matchedRowPairs) {
              const bSlot = beforeGrid.slotsByRow.get(bRowIndex)?.get(bc);
              const aSlot = afterGrid.slotsByRow.get(aRowIndex)?.get(ac);

              if (!bSlot || !aSlot || bSlot.spanning || aSlot.spanning) {
                continue;
              }
              localAlignmentCells += 1;
              const bCell = before.nodes[bSlot.cellIndex];
              const aCell = after.nodes[aSlot.cellIndex];

              if (
                pairByBeforeNow.get(bSlot.cellIndex)?.after === aSlot.cellIndex
              ) {
                score += 2;
              } else if (bCell.text.length > 0 && bCell.text === aCell.text) {
                score += 1.5;
              } else if (bCell.text.length > 0 && aCell.text.length > 0) {
                const sim = Math.max(
                  semanticSimilarity(
                    cachedTokens(tokenCacheBefore, bCell, before),
                    cachedTokens(tokenCacheAfter, aCell, after)
                  ),
                  shortTextSimilarity(
                    stripListPrefix(bCell.text),
                    stripListPrefix(aCell.text)
                  )
                );

                if (sim >= 0.4) score += sim;
              }
            }
            if (score >= 0.9) {
              colEdges.push({
                afterCol: ac,
                beforeCol: bc,
                score: score + (bc === ac ? 0.01 : 0),
              });
            }
          }
        }
        colEdges.sort(
          (left, right) =>
            right.score - left.score ||
            left.beforeCol - right.beforeCol ||
            left.afterCol - right.afterCol
        );
        const alignedCol = new Map<number, number>();
        const usedAfterCols = new Set<number>();

        for (const edge of colEdges) {
          if (
            alignedCol.has(edge.beforeCol) ||
            usedAfterCols.has(edge.afterCol)
          ) {
            continue;
          }
          alignedCol.set(edge.beforeCol, edge.afterCol);
          usedAfterCols.add(edge.afterCol);
        }
        if (
          beforeGrid.maxCol === afterGrid.maxCol &&
          alignedCol.size === beforeGrid.maxCol - 1
        ) {
          let missingBefore = -1;
          let missingAfter = -1;

          for (let col = 0; col < beforeGrid.maxCol; col += 1) {
            if (!alignedCol.has(col)) missingBefore = col;
            if (!usedAfterCols.has(col)) missingAfter = col;
          }
          if (missingBefore !== -1 && missingAfter !== -1) {
            alignedCol.set(missingBefore, missingAfter);
          }
        }

        const beforeRowPos = new Map(
          beforeGrid.rows.map((rowIndex, pos) => [rowIndex, pos])
        );
        const afterRowPos = new Map(
          afterGrid.rows.map((rowIndex, pos) => [rowIndex, pos])
        );

        for (const [bRowIndex, aRowIndex] of matchedRowPairs) {
          const bRowSlots = beforeGrid.slotsByRow.get(bRowIndex);
          const aRowSlots = afterGrid.slotsByRow.get(aRowIndex);

          if (!bRowSlots || !aRowSlots) continue;
          for (const [bc, ac] of alignedCol) {
            const bSlot = bRowSlots.get(bc);
            const aSlot = aRowSlots.get(ac);

            if (!bSlot || !aSlot) continue;
            if (bSlot.spanning || aSlot.spanning) {
              if (
                bSlot.colSpan !== aSlot.colSpan ||
                bSlot.rowSpan !== aSlot.rowSpan
              ) {
                continue;
              }
              let colsAligned = true;

              for (let dc = 1; dc < bSlot.colSpan; dc += 1) {
                if (alignedCol.get(bc + dc) !== ac + dc) {
                  colsAligned = false;
                  break;
                }
              }
              if (!colsAligned) continue;
              if (bSlot.rowSpan > 1) {
                const bPos = beforeRowPos.get(bRowIndex);
                const aPos = afterRowPos.get(aRowIndex);

                if (bPos === undefined || aPos === undefined) continue;
                let rowsAligned = true;

                for (let dr = 1; dr < bSlot.rowSpan; dr += 1) {
                  const bCovered = beforeGrid.rows[bPos + dr];
                  const aCovered = afterGrid.rows[aPos + dr];

                  if (
                    bCovered === undefined ||
                    aCovered === undefined ||
                    pairByBeforeNow.get(bCovered)?.after !== aCovered
                  ) {
                    rowsAligned = false;
                    break;
                  }
                }
                if (!rowsAligned) continue;
              }
            }
            if (
              matchedBefore.has(bSlot.cellIndex) ||
              matchedAfter.has(aSlot.cellIndex)
            ) {
              continue;
            }
            const bCell = before.nodes[bSlot.cellIndex];
            const aCell = after.nodes[aSlot.cellIndex];

            if (
              bCell.type !== aCell.type ||
              !compatibleVoidKind(bCell, aCell)
            ) {
              continue;
            }
            recordPair(bCell, aCell, bCell.canonical === aCell.canonical);
          }
        }
      }

      for (const bucket of deferredDuplicateCells) {
        const availableSources = bucket.sources.filter(
          ({ index }) => !matchedBefore.has(index)
        );
        const availableTargets = bucket.targets.filter(
          ({ index }) => !matchedAfter.has(index)
        );

        if (availableSources.length === 0 || availableTargets.length === 0) {
          continue;
        }
        const sortedSources = availableSources.toSorted(compareNodeOrder);
        const sortedTargets = availableTargets.toSorted(compareNodeOrder);
        const targetByPath = new Map(
          sortedTargets.map((target) => [nodeKey(target), target])
        );
        const usedTargets = new Set<number>();
        const remainingSources: ComparisonIndexNode[] = [];

        for (const source of sortedSources) {
          const target = targetByPath.get(nodeKey(source));

          if (target && !usedTargets.has(target.index)) {
            recordPair(source, target);
            usedTargets.add(target.index);
          } else {
            remainingSources.push(source);
          }
        }
        const remainingTargets = sortedTargets.filter(
          (target) => !usedTargets.has(target.index)
        );

        for (
          let index = 0;
          index < Math.min(remainingSources.length, remainingTargets.length);
          index += 1
        ) {
          recordPair(remainingSources[index], remainingTargets[index]);
        }
        ambiguous = true;
      }
    }

    for (const [root, beforeRoot] of before.roots) {
      const afterRoot = after.roots.get(root);

      if (!afterRoot) continue;
      const beforeNodes = beforeRoot.topLevelIndexes.filter(
        (index) =>
          before.nodes[index].kind === 'element' &&
          !before.nodes[index].blockContainer &&
          !matchedBefore.has(index)
      );
      const afterNodes = afterRoot.topLevelIndexes.filter(
        (index) =>
          after.nodes[index].kind === 'element' &&
          !after.nodes[index].blockContainer &&
          !matchedAfter.has(index)
      );
      const directBeforeNodes = beforeRoot.nodeIndexes.filter(
        (index) =>
          before.nodes[index].kind === 'element' &&
          !before.nodes[index].blockContainer &&
          !matchedBefore.has(index)
      );
      const directAfterNodes = afterRoot.nodeIndexes.filter(
        (index) =>
          after.nodes[index].kind === 'element' &&
          !after.nodes[index].blockContainer &&
          !matchedAfter.has(index)
      );
      const targetWindows = new Map<string, number[][]>();
      const targetWindowCounts = new Map<string, number>();
      const sourceWindows = new Map<string, number[][]>();
      const targetPositionByIndex = new Map(
        afterNodes.map((nodeIndex, position) => [nodeIndex, position])
      );
      const sourcePositionByIndex = new Map(
        beforeNodes.map((nodeIndex, position) => [nodeIndex, position])
      );
      const targetTokenNodes = createTokenNodeIndex(afterNodes, after);
      const sourceTokenNodes = createTokenNodeIndex(beforeNodes, before);
      const directTargetTokenNodes = createTokenNodeIndex(
        directAfterNodes,
        after
      );
      const directSourceTokenNodes = createTokenNodeIndex(
        directBeforeNodes,
        before
      );
      const targetByPath = new Map(
        directAfterNodes.map((index) => [nodeKey(after.nodes[index]), index])
      );
      const sourceByPath = new Map(
        directBeforeNodes.map((index) => [nodeKey(before.nodes[index]), index])
      );
      const bestDirectTargetScore = (source: ComparisonIndexNode) => {
        if (directWindowDisambiguations >= MAX_DIRECT_WINDOW_DISAMBIGUATIONS) {
          return 1;
        }
        const candidates = new Set<number>();
        const samePath = targetByPath.get(nodeKey(source));
        const sourceTokens = nodeSemanticTokens(source, before);

        if (samePath !== undefined) candidates.add(samePath);
        for (const token of sourceTokens) {
          for (const index of directTargetTokenNodes.get(token) ?? []) {
            candidates.add(index);
            if (candidates.size >= DIRECT_CANDIDATES_PER_NODE) break;
          }
          if (candidates.size >= DIRECT_CANDIDATES_PER_NODE) break;
        }
        localAlignmentCells += candidates.size;
        let best = 0;
        for (const index of candidates) {
          if (
            directWindowDisambiguations >= MAX_DIRECT_WINDOW_DISAMBIGUATIONS
          ) {
            return 1;
          }
          directWindowDisambiguations += 1;
          const target = after.nodes[index];
          const targetTokens = nodeSemanticTokens(target, after);

          if (
            !matchedAfter.has(index) &&
            candidateScore(source, target, sourceTokens, targetTokens) >= 0.58
          ) {
            best = Math.max(
              best,
              textSimilarityFromTokens(
                source.text,
                target.text,
                sourceTokens,
                targetTokens
              )
            );
          }
        }

        return best;
      };
      const bestDirectSourceScore = (target: ComparisonIndexNode) => {
        if (directWindowDisambiguations >= MAX_DIRECT_WINDOW_DISAMBIGUATIONS) {
          return 1;
        }
        const candidates = new Set<number>();
        const samePath = sourceByPath.get(nodeKey(target));
        const targetTokens = nodeSemanticTokens(target, after);

        if (samePath !== undefined) candidates.add(samePath);
        for (const token of targetTokens) {
          for (const index of directSourceTokenNodes.get(token) ?? []) {
            candidates.add(index);
            if (candidates.size >= DIRECT_CANDIDATES_PER_NODE) break;
          }
          if (candidates.size >= DIRECT_CANDIDATES_PER_NODE) break;
        }
        localAlignmentCells += candidates.size;
        let best = 0;
        for (const index of candidates) {
          if (
            directWindowDisambiguations >= MAX_DIRECT_WINDOW_DISAMBIGUATIONS
          ) {
            return 1;
          }
          directWindowDisambiguations += 1;
          const source = before.nodes[index];
          const sourceTokens = nodeSemanticTokens(source, before);

          if (
            !matchedBefore.has(index) &&
            candidateScore(source, target, sourceTokens, targetTokens) >= 0.58
          ) {
            best = Math.max(
              best,
              textSimilarityFromTokens(
                source.text,
                target.text,
                sourceTokens,
                targetTokens
              )
            );
          }
        }

        return best;
      };

      for (let start = 0; start < afterNodes.length; start += 1) {
        for (let size = 2; size <= MAX_WINDOW; size += 1) {
          const window = afterNodes.slice(start, start + size);

          if (window.length !== size) continue;
          const text = window.map((index) => after.nodes[index].text).join('');
          const values = targetWindows.get(text) ?? [];

          if (values.length < CANDIDATES_PER_NODE) values.push(window);
          targetWindows.set(text, values);
          targetWindowCounts.set(text, (targetWindowCounts.get(text) ?? 0) + 1);
        }
      }
      for (let start = 0; start < beforeNodes.length; start += 1) {
        for (let size = 2; size <= MAX_WINDOW; size += 1) {
          const window = beforeNodes.slice(start, start + size);

          if (window.length !== size) continue;
          const text = window.map((index) => before.nodes[index].text).join('');
          const values = sourceWindows.get(text) ?? [];

          if (values.length < CANDIDATES_PER_NODE) values.push(window);
          sourceWindows.set(text, values);
        }
      }

      for (let start = 0; start < beforeNodes.length; start += 1) {
        for (let size = 2; size <= MAX_WINDOW; size += 1) {
          const window = beforeNodes.slice(start, start + size);

          if (
            window.length !== size ||
            window.some(
              (index) =>
                matchedBefore.has(index) ||
                before.nodes[index].text.length === 0
            )
          ) {
            continue;
          }
          const text = window.map((index) => before.nodes[index].text).join('');
          const target = targetWindows
            .get(text)
            ?.find((candidate) =>
              candidate.every(
                (index) =>
                  !matchedAfter.has(index) && after.nodes[index].text.length > 0
              )
            );

          localAlignmentCells += 1;
          if (!target || text.length === 0) continue;
          structuralRelations.push(
            Object.freeze({
              after: Object.freeze([...target]),
              before: Object.freeze([...window]),
              kind: 'many',
            })
          );
          window.forEach((index) => matchedBefore.add(index));
          target.forEach((index) => matchedAfter.add(index));
          break;
        }
      }

      let approximateWindowWork = 0;

      for (const sourceIndex of beforeNodes) {
        if (matchedBefore.has(sourceIndex)) continue;
        const source = before.nodes[sourceIndex];
        const exactTarget = targetWindows
          .get(source.text)
          ?.find((window) =>
            window.every(
              (index) =>
                !matchedAfter.has(index) && after.nodes[index].text.length > 0
            )
          );
        const approximate =
          exactTarget || approximateWindowWork >= MAX_APPROXIMATE_WINDOW_WORK
            ? undefined
            : boundedMatchingWindow(
                source.text,
                afterNodes,
                targetPositionByIndex,
                targetTokenNodes,
                after,
                matchedAfter
              );

        approximateWindowWork += approximate?.work ?? 0;
        const target =
          exactTarget ??
          (approximate?.window &&
          approximate.score > bestDirectTargetScore(source)
            ? approximate.window
            : undefined);

        localAlignmentCells +=
          (targetWindows.get(source.text)?.length ?? 0) +
          (approximate?.work ?? 0);
        if (!target) continue;
        structuralRelations.push(
          Object.freeze({
            after: Object.freeze(target),
            before: Object.freeze([sourceIndex]),
            kind: 'split',
          })
        );
        matchedBefore.add(sourceIndex);
        target.forEach((index) => matchedAfter.add(index));
      }

      for (const targetIndex of afterNodes) {
        if (matchedAfter.has(targetIndex)) continue;
        const target = after.nodes[targetIndex];
        const exactSource = sourceWindows
          .get(target.text)
          ?.find((window) =>
            window.every(
              (index) =>
                !matchedBefore.has(index) && before.nodes[index].text.length > 0
            )
          );
        const approximate =
          exactSource || approximateWindowWork >= MAX_APPROXIMATE_WINDOW_WORK
            ? undefined
            : boundedMatchingWindow(
                target.text,
                beforeNodes,
                sourcePositionByIndex,
                sourceTokenNodes,
                before,
                matchedBefore
              );

        approximateWindowWork += approximate?.work ?? 0;
        const source =
          exactSource ??
          (approximate?.window &&
          approximate.score > bestDirectSourceScore(target)
            ? approximate.window
            : undefined);

        localAlignmentCells +=
          (sourceWindows.get(target.text)?.length ?? 0) +
          (approximate?.work ?? 0);
        if (!source) continue;
        structuralRelations.push(
          Object.freeze({
            after: Object.freeze([targetIndex]),
            before: Object.freeze(source),
            kind: 'join',
          })
        );
        matchedAfter.add(targetIndex);
        source.forEach((index) => matchedBefore.add(index));
      }
    }

    await yieldComparisonWork(signal);

    const unmatchedBefore = beforeElements.filter(
      ({ index }) => !matchedBefore.has(index)
    );
    const unmatchedAfter = afterElements.filter(
      ({ index }) => !matchedAfter.has(index)
    );
    const unmatchedAfterByPath = new Map(
      unmatchedAfter.map((node) => [nodeKey(node), node])
    );
    const afterTokens = new Map<number, ReadonlySet<string>>();
    const tokenTargets = new Map<string, number[]>();
    const emptyTargetsByType = new Map<string, number[]>();

    for (const node of unmatchedAfter) {
      const tokens = nodeSemanticTokens(node, after);
      const scope = afterScope(node);

      afterTokens.set(node.index, tokens);
      for (const token of tokens) {
        const key = scopedKey(scope, token);
        const values = tokenTargets.get(key) ?? [];

        if (values.length < CANDIDATES_PER_NODE) values.push(node.index);
        tokenTargets.set(key, values);
      }
      if (node.text.length === 0) {
        const typeKey = scopedKey(scope, node.type ?? '');
        const values = emptyTargetsByType.get(typeKey) ?? [];

        if (values.length < CANDIDATES_PER_NODE) values.push(node.index);
        emptyTargetsByType.set(typeKey, values);
      }
    }

    const candidates: Candidate[] = [];

    for (const source of unmatchedBefore) {
      const sourceTokens = nodeSemanticTokens(source, before);
      const scope = beforeScope(source);
      const targetIndexes = new Set<number>();
      const samePath = unmatchedAfterByPath.get(nodeKey(source));

      if (
        samePath &&
        sameScope(source, samePath) &&
        compatibleVoidKind(source, samePath)
      ) {
        targetIndexes.add(samePath.index);
      }

      for (const token of sourceTokens) {
        for (const target of tokenTargets.get(scopedKey(scope, token)) ?? []) {
          targetIndexes.add(target);
          if (targetIndexes.size >= CANDIDATES_PER_NODE) break;
        }
        if (targetIndexes.size >= CANDIDATES_PER_NODE) break;
      }
      if (source.text.length === 0) {
        for (const target of emptyTargetsByType.get(
          scopedKey(scope, source.type ?? '')
        ) ?? []) {
          targetIndexes.add(target);
          if (targetIndexes.size >= CANDIDATES_PER_NODE) break;
        }
      }

      for (const targetIndex of targetIndexes) {
        if (candidateEdges === MAX_CANDIDATE_EDGES) {
          exhausted = true;
          break;
        }
        candidateEdges += 1;
        work += 1;
        const target = after.nodes[targetIndex];
        const score = candidateScore(
          source,
          target,
          sourceTokens,
          afterTokens.get(targetIndex) ?? new Set()
        );

        if (score >= 0.58) {
          candidates.push({ after: targetIndex, before: source.index, score });
        }
        if (work % YIELD_INTERVAL === 0) await yieldComparisonWork(signal);
      }
      if (exhausted) break;
    }

    candidates
      .toSorted(
        (left, right) =>
          right.score - left.score ||
          compareNodeOrder(
            before.nodes[left.before],
            before.nodes[right.before]
          ) ||
          compareNodeOrder(after.nodes[left.after], after.nodes[right.after])
      )
      .forEach((candidate) => {
        if (
          matchedBefore.has(candidate.before) ||
          matchedAfter.has(candidate.after)
        ) {
          return;
        }
        const pair: NodePair = Object.freeze({
          after: candidate.after,
          before: candidate.before,
          exact: false,
        });

        pairs.push(pair);
        matchedBefore.add(pair.before);
        matchedAfter.add(pair.after);
      });

    // Pair remaining unmatched same-path slots after all content matches are
    // claimed so full in-place rewrites keep element identity without overriding
    // moved content matches.
    if (!exhausted) {
      const pairByBeforeFallback = new Map(
        pairs.map((pair) => [pair.before, pair.after])
      );

      for (const source of unmatchedBefore) {
        if (matchedBefore.has(source.index)) continue;
        const target = unmatchedAfterByPath.get(nodeKey(source));

        if (
          !target ||
          matchedAfter.has(target.index) ||
          !sameScope(source, target) ||
          source.type !== target.type ||
          source.blockContainer !== target.blockContainer ||
          !compatibleVoidKind(source, target)
        ) {
          continue;
        }
        const parentConsistent =
          source.parentIndex === null
            ? target.parentIndex === null
            : target.parentIndex !== null &&
              (pairByBeforeFallback.get(source.parentIndex) ===
                target.parentIndex ||
                (!matchedBefore.has(source.parentIndex) &&
                  !matchedAfter.has(target.parentIndex)));

        if (!parentConsistent) continue;
        const beforeText = stripListPrefix(source.text);
        const afterText = stripListPrefix(target.text);
        const length =
          beforeText.length === 0 && afterText.length === 0
            ? 1
            : Math.min(beforeText.length, afterText.length) /
              Math.max(beforeText.length, afterText.length, 1);
        const properties = propertySimilarity(source, target);
        const structure =
          source.structure?.kind === target.structure?.kind &&
          source.structure !== null &&
          target.structure !== null
            ? 1
            : 0;

        if (length * 0.15 + properties * 0.1 + structure * 0.05 >= 0.18) {
          recordPair(source, target, false);
          pairByBeforeFallback.set(source.index, target.index);
        }
      }
    }

    // Inside a matched grid cell, pair unmatched same-type children at matching
    // positions so an in-place edit to a short cell does not emit a parent text
    // change overlapping child delete and insert changes.
    for (const pair of [...pairs]) {
      const sourceCell = before.nodes[pair.before];
      const targetCell = after.nodes[pair.after];

      if (
        sourceCell.structure?.kind !== 'grid' ||
        sourceCell.structure.role !== 'cell' ||
        targetCell.structure?.kind !== 'grid' ||
        targetCell.structure.role !== 'cell'
      ) {
        continue;
      }
      const sourceChildren = sourceCell.childIndexes.filter(
        (index) => before.nodes[index].kind === 'element'
      );
      const targetChildren = targetCell.childIndexes.filter(
        (index) => after.nodes[index].kind === 'element'
      );

      if (
        sourceChildren.length === 0 ||
        sourceChildren.length !== targetChildren.length
      ) {
        continue;
      }
      for (let childAt = 0; childAt < sourceChildren.length; childAt += 1) {
        const sourceChild = before.nodes[sourceChildren[childAt]];
        const targetChild = after.nodes[targetChildren[childAt]];

        if (
          matchedBefore.has(sourceChild.index) ||
          matchedAfter.has(targetChild.index) ||
          sourceChild.void ||
          targetChild.void ||
          sourceChild.type !== targetChild.type ||
          sourceChild.blockContainer !== targetChild.blockContainer
        ) {
          continue;
        }
        recordPair(sourceChild, targetChild, false);
      }
    }
  }

  const relations: PrimaryRelation[] = [
    ...pairs.map((pair) =>
      Object.freeze({
        after: Object.freeze([pair.after]),
        before: Object.freeze([pair.before]),
        kind: 'match' as const,
      })
    ),
    ...structuralRelations,
  ];
  const relatedBefore = new Set(matchedBefore);
  const relatedAfter = new Set(matchedAfter);
  const siblings = (
    index: ComparisonDocumentIndex,
    node: ComparisonIndexNode
  ) =>
    (node.parentIndex === null
      ? (index.roots.get(node.root)?.topLevelIndexes ?? [])
      : index.nodes[node.parentIndex].childIndexes
    ).filter((child) => index.nodes[child].kind === 'element');
  const parentPairByBefore = new Map(
    pairs.map((pair) => [pair.before, pair.after])
  );
  const parentPairByAfter = new Map(
    pairs.map((pair) => [pair.after, pair.before])
  );
  const contextKey = (root: string | null, parentIndex: number | null) =>
    `${root ?? ''}#${parentIndex ?? 'root'}`;
  const indexExactWindows = (
    index: ComparisonDocumentIndex,
    siblingIndexes: readonly number[],
    related: ReadonlySet<number>
  ) => {
    const byText = new Map<string, number[][]>();

    for (let start = 0; start < siblingIndexes.length; start += 1) {
      let combined = '';
      const window: number[] = [];

      for (
        let size = 1;
        size <= MAX_WINDOW && start + size <= siblingIndexes.length;
        size += 1
      ) {
        const nodeIndex = siblingIndexes[start + size - 1];

        if (related.has(nodeIndex) || index.nodes[nodeIndex].blockContainer) {
          break;
        }
        window.push(nodeIndex);
        combined += index.nodes[nodeIndex].text;
        if (size < 2) continue;
        localAlignmentCells += 1;
        const list = byText.get(combined);

        if (list) list.push([...window]);
        else byText.set(combined, [[...window]]);
      }
    }

    return byText;
  };

  if (!exhausted && !authoritativeIds) {
    const afterRepresentativeByContext = new Map<string, ComparisonIndexNode>();

    for (const target of afterElements) {
      if (relatedAfter.has(target.index) || target.blockContainer) continue;
      const key = contextKey(target.root, target.parentIndex);

      if (!afterRepresentativeByContext.has(key)) {
        afterRepresentativeByContext.set(key, target);
      }
    }

    const splitWindowsByContext = new Map<string, Map<string, number[][]>>();

    for (const source of beforeElements) {
      if (
        relatedBefore.has(source.index) ||
        source.blockContainer ||
        source.text.length === 0
      ) {
        continue;
      }
      const targetParent =
        source.parentIndex === null
          ? null
          : parentPairByBefore.get(source.parentIndex);

      if (source.parentIndex !== null && targetParent === undefined) continue;
      const key = contextKey(source.root, targetParent ?? null);
      const representative = afterRepresentativeByContext.get(key);

      if (!representative) continue;
      let windowsByText = splitWindowsByContext.get(key);

      if (!windowsByText) {
        assertComparisonActive(options.signal);
        windowsByText = indexExactWindows(
          after,
          siblings(after, representative),
          relatedAfter
        );
        splitWindowsByContext.set(key, windowsByText);
      }
      const match = windowsByText
        .get(source.text)
        ?.find((window) => window.every((index) => !relatedAfter.has(index)));

      if (!match) continue;
      relations.push(
        Object.freeze({
          after: Object.freeze(match),
          before: Object.freeze([source.index]),
          kind: 'split',
        })
      );
      relatedBefore.add(source.index);
      match.forEach((index) => relatedAfter.add(index));
    }

    const beforeRepresentativeByContext = new Map<
      string,
      ComparisonIndexNode
    >();

    for (const source of beforeElements) {
      if (relatedBefore.has(source.index) || source.blockContainer) continue;
      const key = contextKey(source.root, source.parentIndex);

      if (!beforeRepresentativeByContext.has(key)) {
        beforeRepresentativeByContext.set(key, source);
      }
    }

    const joinWindowsByContext = new Map<string, Map<string, number[][]>>();

    for (const target of afterElements) {
      if (
        relatedAfter.has(target.index) ||
        target.blockContainer ||
        target.text.length === 0
      ) {
        continue;
      }
      const sourceParent =
        target.parentIndex === null
          ? null
          : parentPairByAfter.get(target.parentIndex);

      if (target.parentIndex !== null && sourceParent === undefined) continue;
      const key = contextKey(target.root, sourceParent ?? null);
      const representative = beforeRepresentativeByContext.get(key);

      if (!representative) continue;
      let windowsByText = joinWindowsByContext.get(key);

      if (!windowsByText) {
        assertComparisonActive(options.signal);
        windowsByText = indexExactWindows(
          before,
          siblings(before, representative),
          relatedBefore
        );
        joinWindowsByContext.set(key, windowsByText);
      }
      const match = windowsByText
        .get(target.text)
        ?.find((window) => window.every((index) => !relatedBefore.has(index)));

      if (!match) continue;
      relations.push(
        Object.freeze({
          after: Object.freeze([target.index]),
          before: Object.freeze(match),
          kind: 'join',
        })
      );
      relatedAfter.add(target.index);
      match.forEach((index) => relatedBefore.add(index));
    }
  }

  const copies: CopyRelation[] = [];
  const copyTargets = maximalUnmatched(after, relatedAfter);

  if (copyTargets.length > 0) {
    const uniqueSourceByCanonical = new Map<
      string,
      ComparisonIndexNode | null
    >();

    for (const source of beforeElements) {
      uniqueSourceByCanonical.set(
        source.canonical,
        uniqueSourceByCanonical.has(source.canonical) ? null : source
      );
    }
    for (const target of copyTargets) {
      const source = uniqueSourceByCanonical.get(target.canonical);

      if (source) {
        copies.push(
          Object.freeze({ after: target.index, before: source.index })
        );
      }
    }
  }

  if (ambiguous) {
    diagnostics.push(
      Object.freeze({
        code: 'ambiguous',
        message:
          'Repeated indistinguishable content was aligned deterministically without claiming historical identity.',
        severity: 'warning',
      })
    );
  }
  if (exhausted) {
    diagnostics.push(
      Object.freeze({
        code: 'work-limit',
        message:
          'Semantic candidate work reached its deterministic limit; unmatched content remains an exact replacement.',
        severity: 'warning',
      })
    );
  }

  const moved = placementPairs(pairs, before, after);
  const byBefore = new Map(pairs.map((pair) => [pair.before, pair]));
  const changes: ComparedChange[] = [];
  let changeIndex = 0;
  let effectIndex = 0;
  let moveIndex = 0;
  const nextMoveId = () => {
    const id = `${comparisonId}:move:${moveIndex}`;

    moveIndex += 1;

    return id;
  };
  const gridRowsOf = (
    index: ComparisonDocumentIndex,
    node: ComparisonIndexNode
  ): ComparisonIndexNode[] => {
    const rows: ComparisonIndexNode[] = [];

    for (const childIdx of node.childIndexes) {
      const child = index.nodes[childIdx];

      if (child.structure?.kind === 'grid' && child.structure.role === 'row') {
        rows.push(child);
      } else if (child.structure === null && child.kind === 'element') {
        rows.push(...gridRowsOf(index, child));
      }
    }

    return rows;
  };
  const cellHasSpan = (cell: ComparisonIndexNode): boolean => {
    if (cell.structure?.kind === 'grid' && cell.structure.role === 'cell') {
      const colSpanKey = cell.structure.columnSpan?.key;
      const rowSpanKey = cell.structure.rowSpan?.key;
      const cs =
        colSpanKey !== undefined ? Number(cell.properties[colSpanKey] ?? 1) : 1;
      const rs =
        rowSpanKey !== undefined ? Number(cell.properties[rowSpanKey] ?? 1) : 1;

      return cs > 1 || rs > 1;
    }

    return false;
  };
  const suppressedColumnMoveCells = new Set<string>();
  const detectedColumnMoves: Array<
    Readonly<{
      afterSpans: readonly ComparisonSpan[];
      beforeSpans: readonly ComparisonSpan[];
      fromIndex: number;
      sourceRoot: string | null;
      tablePath: readonly number[];
      targetRoot: string | null;
      toIndex: number;
    }>
  > = [];

  for (const pair of pairs) {
    const bGrid = before.nodes[pair.before];
    const aGrid = after.nodes[pair.after];

    if (
      bGrid.structure?.kind !== 'grid' ||
      bGrid.structure.role !== 'grid' ||
      aGrid.structure?.kind !== 'grid' ||
      aGrid.structure.role !== 'grid'
    ) {
      continue;
    }
    const bRows = gridRowsOf(before, bGrid);
    const aRows = gridRowsOf(after, aGrid);
    const aRowSet = new Set(aRows.map((row) => row.index));
    const matchedRows: Array<
      Readonly<{
        aCells: readonly ComparisonIndexNode[];
        bCells: readonly ComparisonIndexNode[];
      }>
    > = [];

    for (const bRow of bRows) {
      const rowPair = byBefore.get(bRow.index);

      if (!rowPair || !aRowSet.has(rowPair.after)) continue;
      const aRow = after.nodes[rowPair.after];
      const bCells = bRow.childIndexes.map((idx) => before.nodes[idx]);
      const aCells = aRow.childIndexes.map((idx) => after.nodes[idx]);

      matchedRows.push({ aCells, bCells });
    }
    if (matchedRows.length === 0) continue;
    const width = matchedRows[0].bCells.length;

    if (width < 2) continue;
    let uniformPerm: number[] | null = null;
    let validColumnReorder = true;

    for (const { aCells, bCells } of matchedRows) {
      if (
        bCells.length !== width ||
        aCells.length !== width ||
        bCells.some(cellHasSpan) ||
        aCells.some(cellHasSpan)
      ) {
        validColumnReorder = false;
        break;
      }
      const aIndexByNode = new Map(
        aCells.map((cell, col) => [cell.index, col])
      );
      const perm: number[] = [];

      for (let col = 0; col < width; col += 1) {
        const cellPair = byBefore.get(bCells[col].index);
        const targetCol = cellPair
          ? aIndexByNode.get(cellPair.after)
          : undefined;

        if (targetCol === undefined) {
          validColumnReorder = false;
          break;
        }
        perm.push(targetCol);
      }
      if (!validColumnReorder) break;
      if (uniformPerm === null) uniformPerm = perm;
      else if (perm.some((val, col) => val !== uniformPerm?.[col])) {
        validColumnReorder = false;
        break;
      }
    }
    if (
      !validColumnReorder ||
      !uniformPerm ||
      uniformPerm.every((val, col) => val === col)
    ) {
      continue;
    }

    // Find LIS of `uniformPerm` so stationary columns stay unmoved.
    const dp = new Array<number>(width).fill(1);
    const prev = new Array<number>(width).fill(-1);
    let bestEnd = 0;

    for (let i = 0; i < width; i += 1) {
      for (let j = 0; j < i; j += 1) {
        if (uniformPerm[j] < uniformPerm[i] && dp[j] + 1 > dp[i]) {
          dp[i] = dp[j] + 1;
          prev[i] = j;
        }
      }
      if (dp[i] > dp[bestEnd]) bestEnd = i;
    }
    const stationary = new Set<number>();

    for (let cur = bestEnd; cur !== -1; cur = prev[cur]) stationary.add(cur);

    for (let col = 0; col < width; col += 1) {
      if (stationary.has(col)) continue;
      const toIndex = uniformPerm[col];
      const colBeforeSpans: ComparisonSpan[] = [];
      const colAfterSpans: ComparisonSpan[] = [];

      for (const { aCells, bCells } of matchedRows) {
        const bCell = bCells[col];
        const aCell = aCells[toIndex];

        suppressedColumnMoveCells.add(pairKey(bCell.index, aCell.index));
        colBeforeSpans.push(bCell.span);
        colAfterSpans.push(aCell.span);
      }
      detectedColumnMoves.push({
        afterSpans: Object.freeze(colAfterSpans),
        beforeSpans: Object.freeze(colBeforeSpans),
        fromIndex: col,
        sourceRoot: bGrid.root,
        tablePath: bGrid.path,
        targetRoot: aGrid.root,
        toIndex,
      });
    }
  }
  const addChange = (
    beforeSpans: readonly ComparisonSpan[],
    afterSpans: readonly ComparisonSpan[],
    buildEffects: (add: (effect: EffectInput) => void) => void,
    kind: ComparisonCorrespondence['kind'] = 'primary'
  ) => {
    const effects: ComparisonEffect[] = [];
    const add = (value: EffectInput) => {
      effects.push(
        Object.freeze({
          ...value,
          id: `${comparisonId}:effect:${effectIndex}`,
        })
      );
      effectIndex += 1;
    };

    buildEffects(add);
    if (effects.length === 0) return;
    const correspondence: ComparisonCorrespondence = Object.freeze({
      after: Object.freeze([...afterSpans]),
      before: Object.freeze([...beforeSpans]),
      kind,
    });

    changes.push(
      Object.freeze({
        after: correspondence.after,
        before: correspondence.before,
        correspondence: Object.freeze([correspondence]),
        effects: Object.freeze(effects),
        id: `${comparisonId}:change:${changeIndex}`,
        requiredChangeIds: Object.freeze([]),
      })
    );
    changeIndex += 1;
  };

  for (const relation of relations.toSorted((left, right) => {
    const leftNode = before.nodes[left.before[0]] ?? after.nodes[left.after[0]];
    const rightNode =
      before.nodes[right.before[0]] ?? after.nodes[right.after[0]];

    return compareNodeOrder(leftNode, rightNode);
  })) {
    const beforeSpans = relationSpans(relation.before, before);
    const afterSpans = relationSpans(relation.after, after);

    if (relation.kind !== 'match') {
      const sourceNodes = relation.before.map((index) => before.nodes[index]);
      const targetNodes = relation.after.map((index) => after.nodes[index]);
      const sourceText = sourceNodes.map(({ text }) => text).join('');
      const targetText = targetNodes.map(({ text }) => text).join('');
      const sourceTextRuns = sequenceTextRuns(sourceNodes);
      const targetTextRuns = sequenceTextRuns(targetNodes);
      const textPropertiesChanged =
        stableStringify(
          sourceTextRuns.map(({ properties, text }) =>
            sourceText === targetText ? { properties, text } : properties
          )
        ) !==
        stableStringify(
          targetTextRuns.map(({ properties, text }) =>
            sourceText === targetText ? { properties, text } : properties
          )
        );
      const ownPropertiesChanged =
        stableStringify(sequenceOwnProperties(sourceNodes)) !==
        stableStringify(sequenceOwnProperties(targetNodes));
      const differences = sequenceTextDifferences(
        sourceNodes,
        targetNodes,
        before,
        after
      );

      addChange(beforeSpans, afterSpans, (add) => {
        if (relation.kind === 'split') {
          add({
            after: afterSpans,
            before: beforeSpans,
            kind: 'split',
            parts: relation.after.length,
          });
        } else if (relation.kind === 'join') {
          add({
            after: afterSpans,
            before: beforeSpans,
            kind: 'join',
            parts: relation.before.length,
          });
        } else {
          add({ after: afterSpans, before: beforeSpans, kind: 'structure' });
        }
        if (ownPropertiesChanged || textPropertiesChanged) {
          add({
            after: afterSpans,
            afterProperties: Object.freeze([
              ...targetNodes.map(({ properties }) => properties),
              ...targetTextRuns.map(({ properties }) => properties),
            ]),
            before: beforeSpans,
            beforeProperties: Object.freeze([
              ...sourceNodes.map(({ properties }) => properties),
              ...sourceTextRuns.map(({ properties }) => properties),
            ]),
            kind: 'property',
          });
        }
        differences.forEach((difference) =>
          add({ ...difference, kind: 'text' })
        );
      });
      continue;
    }
    const pair = byBefore.get(relation.before[0]);

    if (!pair) continue;
    const source = before.nodes[pair.before];
    const target = after.nodes[pair.after];
    const isMoved =
      moved.has(pairKey(pair.before, pair.after)) &&
      !suppressedColumnMoveCells.has(pairKey(pair.before, pair.after));
    const ownPlacement =
      isMoved && !hasMovedMatchedAncestor(pair, moved, before, byBefore);

    if (source.canonical === target.canonical && !ownPlacement) continue;
    const propertiesChanged = !jsonEqual(source.properties, target.properties);
    const sourceTextRuns = comparisonTextRuns(source);
    const targetTextRuns = comparisonTextRuns(target);
    const textPropertiesChanged = nodeTextMarksChanged(
      before,
      source,
      after,
      target
    );
    const typeChanged = source.type !== target.type;
    const structureChanged = childOrderChanged(pair, before, after, byBefore);
    const changedDescendants = changedMatchedElementDescendants(
      pair,
      before,
      after,
      byBefore
    );
    const gridChildrenOwnText =
      source.blockContainer && source.structure?.kind === 'grid';
    const differences =
      gridChildrenOwnText ||
      (source.blockContainer && changedDescendants.length > 0)
        ? []
        : textDifferences(source, target, before, after).filter(
            (difference) =>
              !textDifferenceOwnedByDescendant(
                difference,
                changedDescendants,
                before,
                after
              )
          );
    const gridChildrenOwnStructure =
      structureChanged && source.structure?.kind === 'grid';

    if (
      !ownPlacement &&
      !propertiesChanged &&
      !textPropertiesChanged &&
      !typeChanged &&
      !structureChanged &&
      differences.length === 0
    ) {
      continue;
    }

    addChange(beforeSpans, afterSpans, (add) => {
      if (ownPlacement) {
        const unit =
          source.structure?.kind === 'grid' && source.structure.role === 'row'
            ? ('row' as const)
            : source.inline
              ? ('inline' as const)
              : ('block' as const);
        const nodeId = storedElementIdOf(source.node) ?? undefined;

        add({
          after: afterSpans,
          before: beforeSpans,
          kind: 'move',
          moveId: nextMoveId(),
          ...(nodeId !== undefined ? { nodeId } : {}),
          sourcePath: source.path,
          sourceRoot: source.root,
          targetPath: target.path,
          targetRoot: target.root,
          unit,
        });
      }
      if (propertiesChanged || textPropertiesChanged) {
        add({
          after: afterSpans,
          afterProperties: Object.freeze([
            target.properties,
            ...targetTextRuns.map(({ properties }) => properties),
          ]),
          before: beforeSpans,
          beforeProperties: Object.freeze([
            source.properties,
            ...sourceTextRuns.map(({ properties }) => properties),
          ]),
          kind: 'property',
        });
      }
      if (typeChanged) {
        add({
          after: afterSpans,
          afterType: target.type,
          before: beforeSpans,
          beforeType: source.type,
          kind: 'node-type',
        });
      }
      if (structureChanged && !gridChildrenOwnStructure) {
        add({ after: afterSpans, before: beforeSpans, kind: 'structure' });
      }
      differences.forEach((difference) => add({ ...difference, kind: 'text' }));
    });
  }

  for (const colMove of detectedColumnMoves) {
    addChange(colMove.beforeSpans, colMove.afterSpans, (add) => {
      add({
        after: colMove.afterSpans,
        before: colMove.beforeSpans,
        fromIndex: colMove.fromIndex,
        kind: 'move',
        moveId: nextMoveId(),
        sourceRoot: colMove.sourceRoot,
        tablePath: colMove.tablePath,
        targetRoot: colMove.targetRoot,
        toIndex: colMove.toIndex,
        unit: 'column',
      });
    });
  }

  const unmatchedBeforeNodes = maximalUnmatched(before, relatedBefore);
  const unmatchedAfterNodes = maximalUnmatched(after, relatedAfter);
  const beforeWrapperNodes = ancestorsWithMatchedDescendants(
    before,
    relatedBefore
  );
  const afterWrapperNodes = ancestorsWithMatchedDescendants(
    after,
    relatedAfter
  );
  const copyByAfter = new Map(copies.map((copy) => [copy.after, copy]));

  for (const source of unmatchedBeforeNodes) {
    const beforeSpans = Object.freeze([source.span]);
    const wrapper = beforeWrapperNodes.has(source.index);

    addChange(beforeSpans, Object.freeze([]), (add) =>
      add(
        wrapper
          ? {
              action: 'remove',
              after: [],
              before: beforeSpans,
              kind: 'wrapper',
              type: source.type,
            }
          : {
              after: [],
              before: beforeSpans,
              beforeText: blockText(before, source),
              kind: 'delete',
            }
      )
    );
  }
  for (const target of unmatchedAfterNodes) {
    const afterSpans = Object.freeze([target.span]);
    const copy = copyByAfter.get(target.index);
    const wrapper = afterWrapperNodes.has(target.index);

    addChange(
      copy
        ? Object.freeze([before.nodes[copy.before].span])
        : Object.freeze([]),
      afterSpans,
      (add) =>
        add(
          wrapper
            ? {
                action: 'add',
                after: afterSpans,
                before: [],
                kind: 'wrapper',
                type: target.type,
              }
            : {
                after: afterSpans,
                afterText: blockText(after, target),
                before: [],
                kind: 'insert',
              }
        ),
      copy ? 'copy' : 'primary'
    );
  }

  for (const root of [...deletedRoots].sort()) {
    const rootIndex = before.roots.get(root);
    const beforeSpans = Object.freeze([
      Object.freeze({ from: 0, root, to: rootIndex?.length ?? 0 }),
    ]);

    addChange(beforeSpans, Object.freeze([]), (add) =>
      add({ after: [], before: beforeSpans, kind: 'root-delete', root })
    );
  }
  for (const root of [...createdRoots].sort()) {
    const rootIndex = after.roots.get(root);
    const afterSpans = Object.freeze([
      Object.freeze({ from: 0, root, to: rootIndex?.length ?? 0 }),
    ]);

    addChange(Object.freeze([]), afterSpans, (add) =>
      add({ after: afterSpans, before: [], kind: 'root-create', root })
    );
  }

  const beforeNodeBySpan = new Map(
    beforeElements.map((node) => [spanKey(node.span), node])
  );
  const afterNodeBySpan = new Map(
    afterElements.map((node) => [spanKey(node.span), node])
  );
  const unsupportedSpans = uniqueSpans(
    changes.flatMap(({ effects }) =>
      effects.flatMap((effect) => {
        if (
          effect.kind !== 'structure' &&
          effect.kind !== 'wrapper' &&
          effect.kind !== 'node-type'
        ) {
          return [];
        }

        return [
          ...effect.before.filter((value) => {
            const node = beforeNodeBySpan.get(spanKey(value));

            return (
              node?.blockContainer === true &&
              node.structure === null &&
              setMemberOf(before, node) === null
            );
          }),
          ...effect.after.filter((value) => {
            const node = afterNodeBySpan.get(spanKey(value));

            return (
              node?.blockContainer === true &&
              node.structure === null &&
              setMemberOf(after, node) === null
            );
          }),
        ];
      })
    )
  );

  if (unsupportedSpans.length > 0) {
    diagnostics.push(
      Object.freeze({
        code: 'unsupported-structure',
        message:
          'The schema has no logical structure facet for a changed container; exact tree effects are preserved without higher-level grouping.',
        severity: 'info',
        spans: unsupportedSpans,
      })
    );
  }

  assertComparisonActive(signal);

  const visibleEquivalent =
    createdRoots.size === 0 &&
    deletedRoots.size === 0 &&
    beforeElements.length === afterElements.length &&
    pairs.length === beforeElements.length &&
    moved.size === 0 &&
    pairs.every((pair) => {
      const source = before.nodes[pair.before];
      const target = after.nodes[pair.after];

      return (
        source.type === target.type &&
        jsonEqual(source.properties, target.properties) &&
        source.text === target.text &&
        stableStringify(
          comparisonTextRuns(source).map(({ properties, text }) => ({
            properties,
            text,
          }))
        ) ===
          stableStringify(
            comparisonTextRuns(target).map(({ properties, text }) => ({
              properties,
              text,
            }))
          )
      );
    });

  const pairByAfter = new Map(pairs.map((pair) => [pair.after, pair.before]));
  const splitJoinHeads = relations.flatMap((relation) =>
    (relation.kind === 'split' || relation.kind === 'join') &&
    relation.before.length > 0 &&
    relation.after.length > 0
      ? [[relation.before[0], relation.after[0]] as const]
      : []
  );
  const matchedPairs = Object.freeze([
    ...pairs.map((pair) => Object.freeze([pair.before, pair.after] as const)),
    ...splitJoinHeads
      .filter(([, afterIndex]) => !pairByAfter.has(afterIndex))
      .map((pair) => Object.freeze(pair)),
  ]);

  return Object.freeze({
    candidateEdges,
    changes: composeSetMemberGroups(
      composeWrapperGroups(composeLogicalGroups(changes, pairs, before, after)),
      memberPairs,
      before,
      after
    ),
    diagnostics: Object.freeze(diagnostics),
    localAlignmentCells,
    matchedPairs,
    visibleEquivalent,
  });
};
