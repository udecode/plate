import { createEditorViewRuntime } from '../editor-runtime-view';
import type { AnyEditor, Descendant } from '../interfaces';
import { chunkNodes, defineChunkIndex } from './chunker';
import { defaultTokenEstimator, evaluateTokenEstimator } from './tokens';
import {
  type ContextReadTarget,
  ContextValidationError,
  type DocumentChunk,
  type DocumentChunkSnapshot,
  type PackDocumentContextOptions,
  type PackedContext,
  type PackedContextItem,
} from './types';

const isLiveEditor = (target: ContextReadTarget): target is AnyEditor =>
  !Array.isArray(target) &&
  typeof target === 'object' &&
  target !== null &&
  'read' in target;

/** Formats a compact single-line outline summary for an uncovered chunk or document. */
export const formatChunkOutline = (chunk: DocumentChunk): string => {
  const trail = chunk.ancestorBreadcrumb.map((item) => item.label).join(' > ');
  const firstLine = chunk.text.split('\n')[0]?.trim().slice(0, 80) ?? '';

  if (trail.length > 0 && firstLine.length > 0 && !trail.endsWith(firstLine)) {
    return `${trail}: ${firstLine}`;
  }

  return trail || firstLine || `[block ${chunk.startChildIndex}]`;
};

/**
 * Monotonic binary search over independent additive item costs.
 * Returns the largest `k` in `[0, items.length]` with `sum(costs[0..k-1]) <= maxTokens`.
 */
export const binarySearchAdditivePrefix = (
  costs: readonly number[],
  maxTokens: number
): number => {
  const prefix: number[] = [0];
  let sum = 0;

  for (const cost of costs) {
    sum += cost;
    prefix.push(sum);
  }

  let lo = 0;
  let hi = costs.length;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if ((prefix[mid] ?? Number.POSITIVE_INFINITY) <= maxTokens) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  return lo;
};

const DEFAULT_PACK_CHUNK_INDEX = defineChunkIndex('context:pack-doc:default');

const usesDefaultChunkOptions = (
  options: PackDocumentContextOptions
): boolean =>
  options.anchorContextLength === undefined &&
  options.estimateTokens === undefined &&
  options.getHeadingLevel === undefined &&
  options.getNodeLabel === undefined &&
  options.includeBreadcrumbTokens === undefined &&
  options.maxChunkTokens === undefined &&
  options.maxDepth === undefined &&
  options.renderBlock === undefined &&
  options.root === undefined;

/**
 * Packs a single document's `cAST` chunks strictly within `maxTokens` using
 * monotonic two-phase packing:
 * 1. Binary search over independent ranked full-chunk token costs (or exact
 *    linear prefix check when a caller supplies a non-additive `measureRendered`).
 * 2. Optional greedy outline fallback filling remaining budget in descending
 *    relevance order (`detail: 'outline'`, `citable: false`, `anchor: null`).
 */
export const packDocumentContext = (
  target: ContextReadTarget,
  options: PackDocumentContextOptions
): PackedContext => {
  const { maxTokens } = options;

  if (
    typeof maxTokens !== 'number' ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 0
  ) {
    throw new ContextValidationError(
      `maxTokens must be a non-negative integer; received ${String(maxTokens)}.`
    );
  }

  const estimator = options.estimateTokens ?? defaultTokenEstimator;
  const snapshot: DocumentChunkSnapshot = isLiveEditor(target)
    ? (() => {
        const view = options.lens
          ? createEditorViewRuntime(target, { lens: options.lens })
          : target;

        if (options.chunkIndex) {
          return view.read.index(options.chunkIndex);
        }
        if (usesDefaultChunkOptions(options)) {
          return view.read.index(DEFAULT_PACK_CHUNK_INDEX);
        }

        const { root } = options;
        const val = view.read.value();
        const rootNodes =
          root === undefined
            ? (val.children as readonly Descendant[])
            : ((val.roots && Object.hasOwn(val.roots, root)
                ? val.roots[root]
                : undefined) ?? ([] as readonly Descendant[]));
        const { schema } = view.read;

        return chunkNodes(rootNodes, {
          ...options,
          schema: options.schema ?? {
            isInline: (el) => schema.isInline(el),
            isVoid: (el) => schema.isVoid(el),
          },
        });
      })()
    : chunkNodes(target, options);

  if (snapshot.chunks.length === 0) {
    return Object.freeze({
      droppedIds: Object.freeze([]),
      items: Object.freeze([]),
      maxTokens,
      totalTokens: 0,
      truncated: false,
    });
  }

  const focusSet = options.focusBlockIds
    ? new Set(options.focusBlockIds)
    : new Set<string>();
  const focusChunkIndices: number[] = [];

  for (const [i, chunk] of snapshot.chunks.entries()) {
    if (chunk.blockIds.some((id) => focusSet.has(id))) {
      focusChunkIndices.push(i);
    }
  }

  const scored = snapshot.chunks.map((chunk, index) => {
    let score = 1 / (1 + index * 0.01);

    if (chunk.blockIds.some((id) => focusSet.has(id))) {
      score += 10;
    } else if (focusChunkIndices.length > 0) {
      let minDist = Number.POSITIVE_INFINITY;

      for (const fi of focusChunkIndices) {
        const dist = Math.abs(fi - index);

        if (dist < minDist) minDist = dist;
      }
      score += 3 / (1 + minDist);
    }

    if (options.scoreBoosts) {
      for (const blockId of chunk.blockIds) {
        const boost = options.scoreBoosts[blockId];

        if (typeof boost === 'number' && Number.isFinite(boost) && boost > 0) {
          score += boost;
        }
      }
    }

    return { chunk, index, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);

  const selectedFull = new Set<number>();
  let usedTokens = 0;

  const { measureRendered } = options;

  if (measureRendered) {
    const chosen: Array<{
      chunk: DocumentChunk;
      index: number;
      score: number;
    }> = [];

    for (const entry of scored) {
      const trial = [...chosen, entry]
        .sort((a, b) => a.index - b.index)
        .map((item, pos) =>
          toPackedFullItem(item.chunk, item.score, pos, options)
        );
      const cost = evaluateTokenEstimator(() => measureRendered(trial), '');

      if (cost <= maxTokens) {
        chosen.push(entry);
        selectedFull.add(entry.index);
        usedTokens = cost;
      }
    }
  } else {
    const feasible = scored.filter((entry) => entry.chunk.tokens <= maxTokens);
    const costs = feasible.map((entry) => entry.chunk.tokens);
    const k = binarySearchAdditivePrefix(costs, maxTokens);

    for (const entry of feasible.slice(0, k)) {
      selectedFull.add(entry.index);
      usedTokens += entry.chunk.tokens;
    }
  }

  const outlineEntries: Array<{
    chunk: DocumentChunk;
    index: number;
    score: number;
    text: string;
    tokens: number;
  }> = [];

  if (options.outlineFallback) {
    for (const entry of scored) {
      if (selectedFull.has(entry.index)) continue;
      const outlineText = formatChunkOutline(entry.chunk);
      const outlineTokens = evaluateTokenEstimator(estimator, outlineText);

      if (measureRendered) {
        const trial = buildOrderedItems(
          scored,
          selectedFull,
          [
            ...outlineEntries,
            { ...entry, text: outlineText, tokens: outlineTokens },
          ],
          options
        );
        const cost = evaluateTokenEstimator(() => measureRendered(trial), '');

        if (cost <= maxTokens) {
          outlineEntries.push({
            ...entry,
            text: outlineText,
            tokens: outlineTokens,
          });
          usedTokens = cost;
        }
      } else if (usedTokens + outlineTokens <= maxTokens) {
        outlineEntries.push({
          ...entry,
          text: outlineText,
          tokens: outlineTokens,
        });
        usedTokens += outlineTokens;
      }
    }
  }

  const items = buildOrderedItems(
    scored,
    selectedFull,
    outlineEntries,
    options
  );
  const includedIds = new Set(items.map((item) => item.chunkId));
  const droppedIds = snapshot.chunks
    .filter((chunk) => !includedIds.has(chunk.chunkId))
    .map((chunk) => chunk.chunkId);
  const truncated = selectedFull.size < snapshot.chunks.length;

  return Object.freeze({
    droppedIds: Object.freeze(droppedIds),
    items: Object.freeze(items),
    maxTokens,
    totalTokens: usedTokens,
    truncated,
  });
};

const toPackedFullItem = (
  chunk: DocumentChunk,
  score: number,
  blockIndex: number,
  options: PackDocumentContextOptions
): PackedContextItem =>
  Object.freeze({
    ancestorBreadcrumb: chunk.ancestorBreadcrumb,
    anchor: chunk.anchor,
    blockIds: chunk.blockIds,
    chunkId: chunk.chunkId,
    citable: chunk.citable,
    contentBlockLocation: Object.freeze({
      documentIndex: 0,
      endBlockIndex: blockIndex + 1,
      startBlockIndex: blockIndex,
    }),
    contentHash: chunk.contentHash,
    detail: 'full' as const,
    ...(options.docId !== undefined ? { docId: options.docId } : {}),
    ...(options.docTitle !== undefined ? { docTitle: options.docTitle } : {}),
    nodes: chunk.nodes,
    ...(chunk.root !== undefined ? { root: chunk.root } : {}),
    score,
    text: chunk.text,
    tokens: chunk.tokens,
  });

const buildOrderedItems = (
  scored: ReadonlyArray<{
    chunk: DocumentChunk;
    index: number;
    score: number;
  }>,
  selectedFull: ReadonlySet<number>,
  outlineEntries: ReadonlyArray<{
    chunk: DocumentChunk;
    index: number;
    score: number;
    text: string;
    tokens: number;
  }>,
  options: PackDocumentContextOptions
): readonly PackedContextItem[] => {
  const outlineByIndex = new Map(outlineEntries.map((e) => [e.index, e]));
  const combined: Array<
    | { chunk: DocumentChunk; index: number; kind: 'full'; score: number }
    | {
        chunk: DocumentChunk;
        index: number;
        kind: 'outline';
        score: number;
        text: string;
        tokens: number;
      }
  > = [];

  for (const entry of scored) {
    if (selectedFull.has(entry.index)) {
      combined.push({ ...entry, kind: 'full' });
    } else {
      const outline = outlineByIndex.get(entry.index);

      if (outline) {
        combined.push({ ...outline, kind: 'outline' });
      }
    }
  }

  combined.sort((a, b) => a.index - b.index);

  return combined.map((entry, pos) => {
    if (entry.kind === 'full') {
      return toPackedFullItem(entry.chunk, entry.score, pos, options);
    }

    return Object.freeze({
      ancestorBreadcrumb: entry.chunk.ancestorBreadcrumb,
      anchor: null,
      blockIds: entry.chunk.blockIds,
      chunkId: entry.chunk.chunkId,
      citable: false,
      contentBlockLocation: Object.freeze({
        documentIndex: 0,
        endBlockIndex: pos + 1,
        startBlockIndex: pos,
      }),
      contentHash: entry.chunk.contentHash,
      detail: 'outline' as const,
      ...(options.docId !== undefined ? { docId: options.docId } : {}),
      ...(options.docTitle !== undefined ? { docTitle: options.docTitle } : {}),
      ...(entry.chunk.root !== undefined ? { root: entry.chunk.root } : {}),
      score: entry.score,
      text: entry.text,
      tokens: entry.tokens,
    });
  });
};
