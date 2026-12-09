import { defineIndex } from '../core/index-definition';
import { sha256HexSync } from '../core/sha256';
import {
  captureTextQuoteAnchorsInNodes,
  relocateTextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
} from '../core/text-quote-anchor';
import {
  type AnyEditor,
  type Descendant,
  ElementApi,
  type NodeKey,
  type Path,
  type Range,
} from '../interfaces';
import type { EditorIndex, IndexReadContext } from '../interfaces/index-engine';
import {
  assertMaxDepth,
  type BlockUnit,
  extractPlainText,
  findEdgeTextPoint,
  findPointAtBlockOffset,
  formatBreadcrumbHeader,
  getElementId,
  hasStructuralElementChildren,
  KEYED_BLOCK_INDEX_MAX_ENTRIES,
  type NormalizedChunkConfig,
  normalizeChunkConfig,
  resolveNodeAtPath,
  splitBlockNode,
  splitLeafText,
} from './chunker-units';
import { evaluateTokenEstimator, hashBlock, hashRootChildren } from './tokens';
import {
  type AncestorBreadcrumbItem,
  type ChunkNodesOptions,
  type ChunkOptions,
  type ChunkRelocation,
  type ContentBlockLocation,
  type ContextReadTarget,
  ContextValidationError,
  type DocumentChunk,
  type DocumentChunkSnapshot,
  type RelocateTextQuoteOptions,
  type TextQuoteNodesSchema,
} from './types';

type PendingChunk = {
  ancestorBreadcrumb: readonly AncestorBreadcrumbItem[];
  blockIds: string[];
  breadcrumbKey: string;
  breadcrumbTokens: number;
  contentTokens: number;
  endChildIndex: number;
  endPath: Path;
  endSliceOffset?: number;
  hashes: string[];
  nodes: Descendant[];
  startChildIndex: number;
  startPath: Path;
  startSliceOffset?: number;
  texts: string[];
};

const breadcrumbKeyOf = (
  breadcrumb: readonly AncestorBreadcrumbItem[]
): string =>
  breadcrumb
    .map((item) => `${item.kind}:${item.depth}:${item.type}:${item.label}`)
    .join('\u0000');

type BlockIndexEntry = Readonly<{
  blockHash: string;
  units: readonly BlockUnit[];
}>;

const composeChunks = (
  rootNodes: readonly Descendant[],
  perBlockEntries: readonly BlockIndexEntry[],
  config: NormalizedChunkConfig
): DocumentChunkSnapshot => {
  const headingStack: AncestorBreadcrumbItem[] = [];
  const pending: PendingChunk[] = [];
  const blockHashes: string[] = new Array(rootNodes.length);
  let cachedSepTokens: number | undefined;
  const getSepTokens = (): number => {
    if (cachedSepTokens === undefined) {
      cachedSepTokens = evaluateTokenEstimator(config.estimateTokens, '\n\n');
    }

    return cachedSepTokens;
  };

  for (const [childIndex, child] of rootNodes.entries()) {
    const entry = perBlockEntries[childIndex];

    blockHashes[childIndex] = entry ? entry.blockHash : hashBlock(child);
    const units = entry ? entry.units : [];

    for (const unit of units) {
      let startsNewSection = false;

      if (unit.headingItem) {
        while (headingStack.length > 0) {
          const top = headingStack.at(-1);

          if (!top || top.depth < unit.headingItem.depth) break;
          headingStack.pop();
        }
        headingStack.push(unit.headingItem);
        startsNewSection = true;
      }

      const fullBreadcrumb: readonly AncestorBreadcrumbItem[] = Object.freeze([
        ...headingStack,
        ...unit.containerBreadcrumb,
      ]);
      const bcKey = breadcrumbKeyOf(fullBreadcrumb);
      const bcTokens = config.includeBreadcrumbTokens
        ? evaluateTokenEstimator(
            config.estimateTokens,
            formatBreadcrumbHeader(fullBreadcrumb)
          )
        : 0;
      const fullPath: Path = [childIndex, ...unit.localPath];
      const prev = pending.at(-1);

      const needsSep =
        prev !== undefined && prev.texts.length > 0 && unit.text.length > 0;
      const mergeSepTokens = needsSep ? getSepTokens() : 0;

      const canMerge =
        prev !== undefined &&
        !startsNewSection &&
        prev.breadcrumbKey === bcKey &&
        prev.endSliceOffset === undefined &&
        unit.slice === undefined &&
        prev.breadcrumbTokens +
          prev.contentTokens +
          mergeSepTokens +
          unit.tokens <=
          config.maxChunkTokens;

      if (canMerge) {
        for (const id of unit.blockIds) {
          if (!prev.blockIds.includes(id)) prev.blockIds.push(id);
        }
        for (const node of unit.nodes) {
          prev.nodes.push(node);
        }
        prev.hashes.push(unit.hash);
        if (unit.text.length > 0) prev.texts.push(unit.text);
        prev.contentTokens += mergeSepTokens + unit.tokens;
        prev.endChildIndex = childIndex + 1;
        prev.endPath = fullPath;
      } else {
        const effectiveLeafBudget = Math.max(
          1,
          config.maxChunkTokens - bcTokens
        );

        if (
          bcTokens > 0 &&
          bcTokens + unit.tokens > config.maxChunkTokens &&
          unit.text.length > 0 &&
          effectiveLeafBudget < config.maxChunkTokens
        ) {
          const baseOffset = unit.slice?.startOffset ?? 0;
          const reSlices = splitLeafText(
            unit.text,
            effectiveLeafBudget,
            config.estimateTokens
          );

          if (reSlices.length > 1) {
            const isStructuralContainer =
              unit.nodes.length === 1 &&
              unit.nodes[0] !== undefined &&
              ElementApi.isElement(unit.nodes[0]) &&
              hasStructuralElementChildren(unit.nodes[0], config.schema);

            for (const [sliceIdx, slice] of reSlices.entries()) {
              const trimTrailingBlockSep =
                isStructuralContainer &&
                slice.text.endsWith('\n') &&
                slice.endOffset > slice.startOffset + 1;
              const sliceText = trimTrailingBlockSep
                ? slice.text.slice(0, -1)
                : slice.text;
              const absStart = baseOffset + slice.startOffset;
              const absEnd =
                baseOffset +
                (trimTrailingBlockSep ? slice.endOffset - 1 : slice.endOffset);

              pending.push({
                ancestorBreadcrumb: fullBreadcrumb,
                blockIds: [...unit.blockIds],
                breadcrumbKey: bcKey,
                breadcrumbTokens: bcTokens,
                contentTokens: evaluateTokenEstimator(
                  config.estimateTokens,
                  sliceText
                ),
                endChildIndex: childIndex + 1,
                endPath: fullPath,
                endSliceOffset: absEnd,
                hashes: [
                  sha256HexSync(
                    `${unit.hash}:bc:${sliceIdx}:${absStart}:${absEnd}`
                  ),
                ],
                nodes: [...unit.nodes],
                startChildIndex: childIndex,
                startPath: fullPath,
                startSliceOffset: absStart,
                texts: sliceText.length > 0 ? [sliceText] : [],
              });
            }
            continue;
          }
        }

        pending.push({
          ancestorBreadcrumb: fullBreadcrumb,
          blockIds: [...unit.blockIds],
          breadcrumbKey: bcKey,
          breadcrumbTokens: bcTokens,
          contentTokens: unit.tokens,
          endChildIndex: childIndex + 1,
          endPath: fullPath,
          ...(unit.slice ? { endSliceOffset: unit.slice.endOffset } : {}),
          hashes: [unit.hash],
          nodes: [...unit.nodes],
          startChildIndex: childIndex,
          startPath: fullPath,
          ...(unit.slice ? { startSliceOffset: unit.slice.startOffset } : {}),
          texts: unit.text.length > 0 ? [unit.text] : [],
        });
      }
    }
  }

  const chunkRanges = new Array<Range | null>(pending.length);

  for (const [i, item] of pending.entries()) {
    if (config.anchorContextLength === 0) {
      chunkRanges[i] = null;
      continue;
    }

    const startNode = resolveNodeAtPath(rootNodes, item.startPath);
    const endNode = resolveNodeAtPath(rootNodes, item.endPath);

    if (!startNode || !endNode) {
      chunkRanges[i] = null;
      continue;
    }

    if (
      config.renderBlock &&
      (item.startSliceOffset !== undefined || item.endSliceOffset !== undefined)
    ) {
      chunkRanges[i] = null;
      continue;
    }

    const anchorPoint =
      item.startSliceOffset !== undefined
        ? findPointAtBlockOffset(
            startNode,
            item.startPath,
            item.startSliceOffset,
            config.root,
            config.schema
          )
        : findEdgeTextPoint(startNode, item.startPath, 'start', config.root);
    const focusPoint =
      item.endSliceOffset !== undefined
        ? findPointAtBlockOffset(
            endNode,
            item.endPath,
            item.endSliceOffset,
            config.root,
            config.schema
          )
        : findEdgeTextPoint(endNode, item.endPath, 'end', config.root);

    chunkRanges[i] =
      anchorPoint && focusPoint
        ? { anchor: anchorPoint, focus: focusPoint }
        : null;
  }

  const capturedAnchors =
    config.anchorContextLength > 0 && pending.length > 0
      ? captureTextQuoteAnchorsInNodes(rootNodes, chunkRanges, {
          contextLength: config.anchorContextLength,
          ...(config.root !== undefined
            ? {
                root: config.root,
                roots: { [config.root]: rootNodes },
              }
            : {}),
          ...(config.schema ? { schema: config.schema } : {}),
        })
      : pending.map(() => null);

  let totalTokens = 0;
  const chunks: DocumentChunk[] = new Array(pending.length);

  for (const [i, item] of pending.entries()) {
    const text = item.texts.join('\n\n');
    const tokens = item.breadcrumbTokens + item.contentTokens;
    const contentHash = sha256HexSync(
      `${item.breadcrumbKey}\u0001${item.hashes.join('\n')}`
    );
    const anchor = capturedAnchors[i] ?? null;

    totalTokens += tokens;
    chunks[i] = Object.freeze({
      ancestorBreadcrumb: item.ancestorBreadcrumb,
      anchor,
      blockIds: Object.freeze(item.blockIds),
      chunkId: `chk:${contentHash.slice(0, 16)}:${i}`,
      citable: anchor !== null,
      contentBlockLocation: Object.freeze({
        endBlockIndex: i + 1,
        startBlockIndex: i,
      }),
      contentHash,
      endChildIndex: item.endChildIndex,
      nodes: Object.freeze(item.nodes),
      ...(config.root !== undefined ? { root: config.root } : {}),
      startChildIndex: item.startChildIndex,
      text,
      tokens,
    });
  }

  return Object.freeze({
    chunks: Object.freeze(chunks),
    rootHash: sha256HexSync(blockHashes.join('\n')),
    totalTokens,
  });
};

const computeBlockUnitsWithCache = (
  node: Descendant,
  childIndex: number,
  config: NormalizedChunkConfig,
  cache: WeakMap<object, readonly BlockUnit[]>
): readonly BlockUnit[] => {
  const canCache =
    node !== null &&
    typeof node === 'object' &&
    Object.isFrozen(node) &&
    config.renderBlock === undefined;

  if (canCache) {
    const cached = cache.get(node);

    if (cached !== undefined) return cached;
  }

  let headingItem: AncestorBreadcrumbItem | null = null;

  if (ElementApi.isElement(node)) {
    const level = config.getHeadingLevel(node);

    if (level !== null) {
      const id = getElementId(node);

      headingItem = Object.freeze({
        ...(id ? { blockId: id } : {}),
        depth: level,
        kind: 'heading' as const,
        label: extractPlainText(node, config.schema).trim().slice(0, 120),
        type: node.type,
      });
    }
  }

  const units = Object.freeze(
    splitBlockNode(node, config, [], [], childIndex, headingItem)
  );

  if (canCache) {
    cache.set(node, units);
  }

  return units;
};

const arraysEqual = <T>(
  a: readonly T[],
  b: readonly T[],
  eq: (x: T, y: T) => boolean
): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (const [i, av] of a.entries()) {
    const bv = b[i];

    if (bv === undefined || !eq(av, bv)) return false;
  }

  return true;
};

const blockEntryEqual = (a: BlockIndexEntry, b: BlockIndexEntry): boolean =>
  a.blockHash === b.blockHash &&
  arraysEqual(
    a.units,
    b.units,
    (x, y) => x.hash === y.hash && x.tokens === y.tokens && x.text === y.text
  );

const chunkSnapshotEqual = (
  a: DocumentChunkSnapshot,
  b: DocumentChunkSnapshot
): boolean =>
  a.rootHash === b.rootHash &&
  a.totalTokens === b.totalTokens &&
  arraysEqual(
    a.chunks,
    b.chunks,
    (x, y) =>
      x.chunkId === y.chunkId &&
      x.contentHash === y.contentHash &&
      x.tokens === y.tokens &&
      x.text === y.text
  );

const schemaFromIndexCtx = (ctx: IndexReadContext): TextQuoteNodesSchema => ({
  isInline: (el) => ctx.schema.isInline(el),
  isVoid: (el) => ctx.schema.isVoid(el),
});

/**
 * Defines a genuine `#2` Salsa `EditorIndex<DocumentChunkSnapshot>` backed by a
 * two-level per-block keyed index plus a per-element `WeakMap` cache.
 *
 * Editing one block re-splits, re-hashes, and re-estimates only that block on
 * live editors, `#4` lens views, frozen snapshots, and documents past 10k blocks.
 */
export const defineChunkIndex = (
  name: string,
  options?: ChunkOptions
): EditorIndex<DocumentChunkSnapshot> => {
  const baseConfig = normalizeChunkConfig(options);
  const blockUnitCache = new WeakMap<object, readonly BlockUnit[]>();

  const perBlockIndex = defineIndex<BlockIndexEntry, NodeKey>(`${name}:block`, {
    compute: (ctx, key) => {
      const node = ctx.nodes.node(key, baseConfig.root);

      if (!node) {
        return Object.freeze({
          blockHash: '',
          units: Object.freeze([]),
        });
      }
      const configWithSchema: NormalizedChunkConfig = {
        ...baseConfig,
        schema: schemaFromIndexCtx(ctx),
      };
      const descendant = node as Descendant;

      return Object.freeze({
        blockHash: hashBlock(descendant),
        units: computeBlockUnitsWithCache(
          descendant,
          0,
          configWithSchema,
          blockUnitCache
        ),
      });
    },
    equals: blockEntryEqual,
    keyed: true,
    maxEntries: KEYED_BLOCK_INDEX_MAX_ENTRIES,
  });

  return defineIndex<DocumentChunkSnapshot>(name, {
    compute: (ctx) => {
      const children = ctx.nodes.children(
        baseConfig.root
      ) as readonly Descendant[];

      assertMaxDepth(children, baseConfig.maxDepth);

      const configWithSchema: NormalizedChunkConfig = {
        ...baseConfig,
        schema: schemaFromIndexCtx(ctx),
      };
      const perBlockEntries = new Array<BlockIndexEntry>(children.length);

      for (const [i, child] of children.entries()) {
        if (configWithSchema.renderBlock) {
          perBlockEntries[i] = Object.freeze({
            blockHash: hashBlock(child),
            units: computeBlockUnitsWithCache(
              child,
              i,
              configWithSchema,
              blockUnitCache
            ),
          });
        } else {
          const key = ctx.key(child);

          perBlockEntries[i] = ctx.index(perBlockIndex, key);
        }
      }

      return composeChunks(children, perBlockEntries, configWithSchema);
    },
    equals: chunkSnapshotEqual,
  });
};

const defaultDetachedCache = new WeakMap<object, readonly BlockUnit[]>();

/**
 * Pure detached `cAST` recursive split-then-merge AST chunker over raw `Descendant[]` nodes.
 * Validates `maxDepth` iteratively before traversal so deeply nested input throws
 * `ContextValidationError` instead of `RangeError`.
 */
export const chunkNodes = (
  nodes: readonly Descendant[],
  options?: ChunkNodesOptions
): DocumentChunkSnapshot => {
  if (!Array.isArray(nodes)) {
    throw new ContextValidationError('chunkNodes expects an array of nodes.');
  }

  const config = normalizeChunkConfig(options);

  assertMaxDepth(nodes, config.maxDepth);

  if (nodes.length === 0) {
    return Object.freeze({
      chunks: Object.freeze([]),
      rootHash: hashRootChildren([]),
      totalTokens: 0,
    });
  }

  const useDefaultCache =
    options?.estimateTokens === undefined &&
    options?.getHeadingLevel === undefined &&
    options?.getNodeLabel === undefined &&
    options?.maxChunkTokens === undefined &&
    options?.renderBlock === undefined &&
    options?.schema === undefined;
  const cache: WeakMap<object, readonly BlockUnit[]> = useDefaultCache
    ? defaultDetachedCache
    : new WeakMap<object, readonly BlockUnit[]>();
  const perBlockEntries = new Array<BlockIndexEntry>(nodes.length);

  for (const [i, node] of nodes.entries()) {
    perBlockEntries[i] = Object.freeze({
      blockHash: hashBlock(node),
      units: computeBlockUnitsWithCache(node, i, config, cache),
    });
  }

  return composeChunks(nodes, perBlockEntries, config);
};

/**
 * Resolves an Anthropic Citations half-open `ContentBlockLocation`
 * (`[startBlockIndex, endBlockIndex)`, optionally scoped by `documentIndex`)
 * strictly against the exact chunk snapshot or packed context sent to a model.
 *
 * Fails closed to `[]` on invalid, inverted, or out-of-range indices.
 */
export const resolveCitationLocation = <
  TItem extends Readonly<{ contentBlockLocation: ContentBlockLocation }>,
>(
  source:
    | Readonly<{ chunks: readonly TItem[] }>
    | Readonly<{ items: readonly TItem[] }>
    | readonly TItem[],
  location: ContentBlockLocation
): readonly TItem[] => {
  const list: readonly TItem[] = Array.isArray(source)
    ? source
    : 'chunks' in source
      ? source.chunks
      : (source as Readonly<{ items: readonly TItem[] }>).items;

  if (
    !location ||
    !Number.isInteger(location.startBlockIndex) ||
    !Number.isInteger(location.endBlockIndex) ||
    location.startBlockIndex < 0 ||
    location.endBlockIndex <= location.startBlockIndex
  ) {
    return Object.freeze([]);
  }

  const { documentIndex } = location;

  if (
    documentIndex !== undefined &&
    (!Number.isInteger(documentIndex) || documentIndex < 0)
  ) {
    return Object.freeze([]);
  }

  if (documentIndex === undefined) {
    let firstDocIdx: number | undefined;

    for (const item of list) {
      const idx = item.contentBlockLocation.documentIndex ?? 0;

      if (firstDocIdx === undefined) {
        firstDocIdx = idx;
      } else if (idx !== firstDocIdx) {
        return Object.freeze([]);
      }
    }
  }

  const matchingDocItems =
    documentIndex !== undefined
      ? list.filter(
          (item) =>
            (item.contentBlockLocation.documentIndex ?? 0) === documentIndex
        )
      : list;

  if (location.endBlockIndex > matchingDocItems.length) {
    return Object.freeze([]);
  }

  const matched = matchingDocItems.filter(
    (item) =>
      item.contentBlockLocation.startBlockIndex >= location.startBlockIndex &&
      item.contentBlockLocation.endBlockIndex <= location.endBlockIndex
  );

  return Object.freeze(matched);
};

const isLiveEditor = (target: ContextReadTarget): target is AnyEditor =>
  !Array.isArray(target) &&
  typeof target === 'object' &&
  target !== null &&
  'read' in target;

/**
 * Relocates a `DocumentChunk` or `PackedContextItem` back onto a live `Editor`
 * (or `#4` `EditorView`) or detached `Descendant[]` tree.
 *
 * Prefers exact `#22` `TextQuoteAnchor` relocation when present, falling back
 * to live `blockIds` verification and `#22` fuzzy recovery.
 */
export const relocateChunk = (
  target: ContextReadTarget,
  chunk: Pick<DocumentChunk, 'anchor' | 'blockIds' | 'root'>,
  options?: RelocateTextQuoteOptions &
    Readonly<{ schema?: TextQuoteNodesSchema }>
): ChunkRelocation => {
  if (chunk.anchor) {
    const relocated = isLiveEditor(target)
      ? relocateTextQuoteAnchor(target, chunk.anchor, options)
      : relocateTextQuoteAnchorInNodes(target, chunk.anchor, {
          ...options,
          ...(chunk.root !== undefined
            ? { roots: { [chunk.root]: target } }
            : {}),
        });

    if (relocated.status === 'exact') {
      return Object.freeze({
        blockIds: chunk.blockIds,
        range: relocated.range,
        status: 'exact' as const,
      });
    }
    if (relocated.status === 'fuzzy') {
      return Object.freeze({
        blockIds: chunk.blockIds,
        distance: relocated.distance,
        range: relocated.range,
        status: 'fuzzy' as const,
      });
    }
  }

  if (chunk.blockIds.length > 0) {
    let surviving: string[];

    if (isLiveEditor(target)) {
      surviving = [];

      for (const blockId of chunk.blockIds) {
        const entry = target.read.nodes.byId(blockId);

        if (entry && entry.root === chunk.root) {
          surviving.push(blockId);
        }
      }
    } else {
      const found = new Set<string>();
      const stack: Descendant[] = [...target];

      while (stack.length > 0) {
        const curr = stack.pop();

        if (!curr) break;
        const id = getElementId(curr);

        if (id) found.add(id);
        if (ElementApi.isElement(curr)) {
          for (const child of curr.children) stack.push(child);
        }
      }

      surviving = chunk.blockIds.filter((id) => found.has(id));
    }

    if (surviving.length > 0) {
      return Object.freeze({
        blockIds: Object.freeze(surviving),
        range: null,
        status: 'exact' as const,
      });
    }
  }

  return Object.freeze({ status: 'orphaned' as const });
};
