import type { JsonNode } from '../../core/change/tokens';
import type { NodeKey } from '../../interfaces/editor';
import { createHeightMap, type HeightMap } from '../../layout/height-map';
import {
  DEFAULT_SKELETON_BLOCK_HEIGHT,
  DEFAULT_SKELETON_PAGE_LIMIT,
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentBlockRange,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  hashDocumentBlock,
  type HydratedDocumentBlock,
} from '../../sync/wire/skeleton';
import {
  getAttachedMemoryGovernor,
  registerMemoryGovernorHost,
} from '../../telemetry/internal';
import type { DocId } from '../types';
import type {
  DocumentBlockSource,
  DocumentSkeletonView,
  DocumentSkeletonViewSnapshot,
  DocumentSkeletonViewport,
} from './skeleton-types';

const DEFAULT_MAX_CACHED_BLOCKS = 512;
const DEFAULT_LAYOUT_KEY = 'default';
let nextSkeletonPoolSeq = 0;

const estimateHydratedBlockBytes = (block: HydratedDocumentBlock): number => {
  try {
    return JSON.stringify(block.node).length * 2 + 128;
  } catch {
    return 512;
  }
};

export type CreateDocumentSkeletonViewOptions = Readonly<{
  defaultBlockHeight?: number;
  docId: DocId;
  initialSkeleton: DocumentSkeleton;
  layoutKey?: string;
  localSource?: DocumentBlockSource;
  maxCachedBlocks?: number;
  onClose?: () => void;
  pageLimit?: number;
  primarySource: DocumentBlockSource;
}>;

const syntheticKeyOf = (blockId: string): NodeKey =>
  `skel:${blockId}` as unknown as NodeKey;

/**
 * Internal implementation of the single read-only `DocumentSkeletonView` handle
 * returned by `openDocumentSkeleton(workspace, idOrUrl, options?)`.
 *
 * Keeps `#17` `HeightMap` private, treats persisted heights strictly as estimates
 * (`estimatedHeight`, never `measured: true`), fences every page/block read by
 * `viewRevision`, deduplicates in-flight fetches, and skips unchanged blocks via
 * `knownHashes`.
 */
export const createDocumentSkeletonView = (
  options: CreateDocumentSkeletonViewOptions
): DocumentSkeletonView &
  Readonly<{
    markInvalidated: () => void;
    markRevoked: () => void;
  }> => {
  const { docId, localSource, primarySource } = options;
  const layoutKey = options.layoutKey ?? DEFAULT_LAYOUT_KEY;
  const defaultBlockHeight =
    options.defaultBlockHeight !== undefined &&
    Number.isFinite(options.defaultBlockHeight) &&
    options.defaultBlockHeight > 0
      ? options.defaultBlockHeight
      : DEFAULT_SKELETON_BLOCK_HEIGHT;
  const maxCachedBlocks = Math.max(
    16,
    Math.floor(options.maxCachedBlocks ?? DEFAULT_MAX_CACHED_BLOCKS)
  );
  const pageLimit = Math.max(
    1,
    Math.floor(options.pageLimit ?? DEFAULT_SKELETON_PAGE_LIMIT)
  );

  let status: DocumentSkeletonViewSnapshot['status'] = 'ready';
  let closed = false;
  let { viewRevision } = options.initialSkeleton;
  let { blockCount } = options.initialSkeleton;
  let { schema } = options.initialSkeleton;
  let { nextStart } = options.initialSkeleton;

  const skeletonBlocks: Array<DocumentSkeletonBlock | undefined> = Array.from({
    length: blockCount,
  });
  const indexById = new Map<string, number>();

  // Bounded recency-ordered map: insertion order tracks recency.
  const blockCache = new Map<string, HydratedDocumentBlock>();
  const blockBytes = new Map<string, number>();
  let totalCachedBytes = 0;
  let activeViewportIds = new Set<string>();
  const inFlightKnownHashCounts = new Map<string, number>();
  let unregisterGovernorPool: (() => void) | null = null;
  const measuredHeightById = new Map<
    string,
    Readonly<{ hash: string; height: number }>
  >();
  const listeners = new Set<() => void>();

  let heightMap: HeightMap = createHeightMap([], { defaultBlockHeight });
  let snapshotCache: DocumentSkeletonViewSnapshot | null = null;
  let activeRefresh: Promise<DocumentSkeleton | null> | null = null;
  let revisionEpoch = 0;

  const isBlockPinned = (id: string): boolean =>
    activeViewportIds.has(id) || (inFlightKnownHashCounts.get(id) ?? 0) > 0;

  const cacheDelete = (id: string): number => {
    if (!blockCache.delete(id)) return 0;
    const bytes = blockBytes.get(id) ?? 0;

    blockBytes.delete(id);
    totalCachedBytes = Math.max(0, totalCachedBytes - bytes);

    return bytes;
  };

  const cacheClear = (): void => {
    blockCache.clear();
    blockBytes.clear();
    totalCachedBytes = 0;
  };

  const computePinnedBytes = (): number => {
    let pinned = 0;

    for (const [id, bytes] of blockBytes) {
      if (isBlockPinned(id)) {
        pinned += bytes;
      }
    }

    return pinned;
  };

  const evictUnpinnedBytes = (targetBytes: number): number => {
    if (targetBytes <= 0) return 0;
    let freed = 0;

    for (const id of [...blockCache.keys()]) {
      if (freed >= targetBytes) break;
      if (isBlockPinned(id)) continue;
      freed += cacheDelete(id);
    }

    return freed;
  };

  const isClosedOrRevoked = (): boolean => closed || status === 'revoked';

  const rebuildHeightMap = (): void => {
    const entries = Array.from({ length: blockCount }, (_, index) => {
      const meta = skeletonBlocks[index];
      const id = meta?.id ?? `__pending_${index}`;
      const hash = meta?.hash ?? '';
      const sessionMeasured = meta
        ? measuredHeightById.get(meta.id)
        : undefined;

      if (sessionMeasured !== undefined && sessionMeasured.hash === hash) {
        return {
          blockHash: hash,
          height: sessionMeasured.height,
          key: syntheticKeyOf(id),
          measured: true as const,
        };
      }

      // Persisted height hints seed estimatedHeight only, never measured: true.
      return {
        blockHash: hash,
        estimatedHeight: meta?.heightHint ?? null,
        key: syntheticKeyOf(id),
        measured: false as const,
      };
    });

    heightMap = createHeightMap(entries, { defaultBlockHeight });
  };

  const applySkeletonPage = (
    page: DocumentSkeleton,
    replaceAll: boolean
  ): void => {
    const revisionChanged = replaceAll || page.viewRevision !== viewRevision;

    if (revisionChanged) {
      revisionEpoch += 1;
      activeViewportIds = new Set();
      ({ blockCount, schema, viewRevision } = page);
      skeletonBlocks.length = blockCount;
      skeletonBlocks.fill(undefined);
      indexById.clear();
    }

    for (let i = 0; i < page.blocks.length; i += 1) {
      const index = page.start + i;

      if (index < blockCount) {
        const block = page.blocks[i];

        skeletonBlocks[index] = block;
        indexById.set(block.id, index);

        // Evict cached hydrated block if its hash changed.
        const cached = blockCache.get(block.id);

        if (cached && cached.hash !== block.hash) {
          cacheDelete(block.id);
        }
        const measured = measuredHeightById.get(block.id);

        if (measured && measured.hash !== block.hash) {
          measuredHeightById.delete(block.id);
        }
      }
    }

    // Recompute next unloaded offset.
    let firstGap: number | undefined;

    for (let i = 0; i < blockCount; i += 1) {
      if (skeletonBlocks[i] === undefined) {
        firstGap = i;
        break;
      }
    }
    nextStart = firstGap;

    if (revisionChanged) {
      // Purge cached blocks whose IDs no longer appear in the loaded skeleton or whose
      // hash mismatched, preventing narrowed-lens or deleted block retention.
      // Keep measured heights for unloaded pages (they store only hash+number and are
      // matched strictly by hash in rebuildHeightMap; revoked/closed views clear them).
      for (const [id, cached] of [...blockCache.entries()]) {
        const idx = indexById.get(id);
        const meta = idx === undefined ? undefined : skeletonBlocks[idx];

        if (!meta || meta.hash !== cached.hash) {
          cacheDelete(id);
        }
      }
    }

    rebuildHeightMap();
  };

  const cachePut = (block: HydratedDocumentBlock): void => {
    cacheDelete(block.id);
    const bytes = estimateHydratedBlockBytes(block);

    blockCache.set(block.id, block);
    blockBytes.set(block.id, bytes);
    totalCachedBytes += bytes;

    let scanned = 0;
    const limit = blockCache.size;

    while (blockCache.size > maxCachedBlocks && scanned < limit) {
      scanned += 1;
      let evicted = false;

      for (const candidateId of blockCache.keys()) {
        if (isBlockPinned(candidateId)) continue;
        cacheDelete(candidateId);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }

    getAttachedMemoryGovernor(view)?.markDirty();
  };

  const notify = (): void => {
    snapshotCache = null;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const buildSnapshot = (): DocumentSkeletonViewSnapshot => {
    if (snapshotCache !== null) return snapshotCache;
    const loadedBlocks = skeletonBlocks.filter(
      (b): b is DocumentSkeletonBlock => b !== undefined
    );

    snapshotCache = Object.freeze({
      blockCount,
      cachedBlockCount: blockCache.size,
      docId,
      loadedSkeletonCount: loadedBlocks.length,
      nextStart,
      schema,
      status,
      totalHeight: heightMap.totalHeight('flow'),
      viewRevision,
    });

    return snapshotCache;
  };

  // Seed initial skeleton page.
  applySkeletonPage(options.initialSkeleton, true);

  const buildKnownHashes = (ids: readonly string[]): Record<string, string> => {
    const known: Record<string, string> = {};

    for (const id of ids) {
      const cached = blockCache.get(id);

      if (cached) known[id] = cached.hash;
    }

    return known;
  };

  const refreshSkeleton = async (
    signal?: AbortSignal
  ): Promise<DocumentSkeleton | null> => {
    if (closed || status === 'revoked') return null;
    if (activeRefresh) return activeRefresh;

    const startEpoch = revisionEpoch;
    const run = (async () => {
      const next = await primarySource.getDocumentSkeleton(docId, {
        layoutKey,
        limit: pageLimit,
        signal,
        start: 0,
      });

      if (isClosedOrRevoked()) return null;
      if (!next) {
        status = 'revoked';
        cacheClear();
        measuredHeightById.clear();
        notify();

        return null;
      }
      if (revisionEpoch === startEpoch) {
        applySkeletonPage(next, true);
        status = 'ready';
        notify();
      }

      return next;
    })();

    const wrapped = run.finally(() => {
      if (activeRefresh === wrapped) activeRefresh = null;
    });

    activeRefresh = wrapped;

    return wrapped;
  };

  const hydrateFromSources = async (
    query: DocumentBlockQuery,
    signal?: AbortSignal
  ): Promise<DocumentBlockBatch | null> => {
    if (closed || status === 'revoked') return null;

    if (
      query.expectedRevision !== undefined &&
      query.expectedRevision !== viewRevision
    ) {
      return Object.freeze({
        blocks: Object.freeze([]),
        missingIds: Object.freeze([]),
        revisionMismatch: true as const,
        unchangedIds: Object.freeze([]),
        viewRevision,
      });
    }

    if (status === 'stale') {
      const refreshed = await refreshSkeleton(signal);

      if (!refreshed || isClosedOrRevoked()) return null;
      if (
        query.expectedRevision !== undefined &&
        query.expectedRevision !== viewRevision
      ) {
        return Object.freeze({
          blocks: Object.freeze([]),
          missingIds: Object.freeze([]),
          revisionMismatch: true as const,
          unchangedIds: Object.freeze([]),
          viewRevision,
        });
      }
    }

    const targetIds: string[] = [];
    let hasUnloadedRangeIndex = false;

    if ('range' in query) {
      const start = Math.max(
        0,
        Math.min(blockCount, Math.floor(query.range.start))
      );
      const end = Math.max(
        start,
        Math.min(blockCount, Math.floor(query.range.end))
      );

      for (let i = start; i < end; i += 1) {
        const meta = skeletonBlocks[i];

        if (meta) {
          targetIds.push(meta.id);
        } else {
          hasUnloadedRangeIndex = true;
        }
      }
    } else {
      targetIds.push(...query.blockIds);
    }

    const mergedKnown: Record<string, string> = {
      ...buildKnownHashes(targetIds),
      ...query.knownHashes,
    };
    const pinnedKnownIds = Object.keys(mergedKnown);

    for (const id of pinnedKnownIds) {
      inFlightKnownHashCounts.set(
        id,
        (inFlightKnownHashCounts.get(id) ?? 0) + 1
      );
    }

    const requestEpoch = revisionEpoch;
    const verifiedLocalBlocks: HydratedDocumentBlock[] = [];
    const verifiedLocalIds = new Set<string>();

    try {
      // 1. Check injectable local #9 SQLite cache first when present, computing
      // `hashDocumentBlock(blk.node)` and matching against the authoritative primary skeleton.
      if (localSource && targetIds.length > 0) {
        const verifiedUnchangedIds: string[] = [];
        const localLookupIds: string[] = [];

        for (const id of targetIds) {
          const idx = indexById.get(id);
          const meta = idx === undefined ? undefined : skeletonBlocks[idx];

          if (!meta) continue;
          if (mergedKnown[id] === meta.hash) {
            verifiedUnchangedIds.push(id);
          } else {
            localLookupIds.push(id);
          }
        }

        if (localLookupIds.length > 0) {
          const localBatch = await localSource.hydrateBlocks(
            docId,
            {
              blockIds: localLookupIds,
              ...(query.maxBytes === undefined
                ? {}
                : { maxBytes: query.maxBytes }),
            },
            { signal }
          );

          if (isClosedOrRevoked()) return null;
          if (localBatch && revisionEpoch === requestEpoch) {
            for (const blk of localBatch.blocks) {
              const idx = indexById.get(blk.id);
              const meta = idx === undefined ? undefined : skeletonBlocks[idx];

              if (
                meta &&
                blk.hash === meta.hash &&
                hashDocumentBlock(blk.node) === meta.hash
              ) {
                verifiedLocalBlocks.push(blk);
                verifiedLocalIds.add(blk.id);
                mergedKnown[blk.id] = meta.hash;
              }
            }
          }
        }

        if (
          !hasUnloadedRangeIndex &&
          revisionEpoch === requestEpoch &&
          targetIds.every((id) => {
            const idx = indexById.get(id);
            const meta = idx === undefined ? undefined : skeletonBlocks[idx];

            return (
              meta !== undefined &&
              (verifiedLocalIds.has(id) || mergedKnown[id] === meta.hash)
            );
          })
        ) {
          for (const blk of verifiedLocalBlocks) {
            cachePut(blk);
          }
          notify();

          return Object.freeze({
            blocks: Object.freeze(verifiedLocalBlocks),
            missingIds: Object.freeze([]),
            unchangedIds: Object.freeze(verifiedUnchangedIds),
            viewRevision,
          });
        }
      }

      // 2. Fetch missing/updated blocks from primary source (WorkspaceSyncServer or local doc).
      const batch = await primarySource.hydrateBlocks(
        docId,
        {
          ...query,
          expectedRevision: query.expectedRevision ?? viewRevision,
          knownHashes: mergedKnown,
        },
        { signal }
      );

      if (isClosedOrRevoked()) return null;
      if (!batch) {
        status = 'revoked';
        activeViewportIds = new Set();
        inFlightKnownHashCounts.clear();
        cacheClear();
        measuredHeightById.clear();
        notify();

        return null;
      }

      if (batch.revisionMismatch) {
        if (query.expectedRevision !== undefined) {
          return batch;
        }
        const refreshed = await refreshSkeleton(signal);

        if (!refreshed) return null;

        return await hydrateFromSources(
          {
            ...query,
            expectedRevision: refreshed.viewRevision,
          },
          signal
        );
      }

      if (revisionEpoch !== requestEpoch) {
        return batch;
      }

      for (const blk of verifiedLocalBlocks) {
        cachePut(blk);
      }
      for (const blk of batch.blocks) {
        cachePut(blk);
      }
      notify();

      if (verifiedLocalBlocks.length > 0) {
        const combinedBlocks = [...verifiedLocalBlocks, ...batch.blocks];
        const filteredUnchanged = batch.unchangedIds.filter(
          (id) => !verifiedLocalIds.has(id)
        );

        return Object.freeze({
          ...batch,
          blocks: Object.freeze(combinedBlocks),
          unchangedIds: Object.freeze(filteredUnchanged),
        });
      }

      return batch;
    } finally {
      for (const id of pinnedKnownIds) {
        const nextCount = (inFlightKnownHashCounts.get(id) ?? 0) - 1;

        if (nextCount <= 0) {
          inFlightKnownHashCounts.delete(id);
        } else {
          inFlightKnownHashCounts.set(id, nextCount);
        }
      }
    }
  };

  const visibleRange = (
    startY: number,
    endY: number,
    overscanBlocks = 4
  ): DocumentSkeletonViewport => {
    const range = heightMap.visibleRange(startY, endY, overscanBlocks, 'flow');
    const blocks: DocumentSkeletonBlock[] = [];

    if (blockCount > 0 && range.endIndex >= range.startIndex) {
      for (let i = range.startIndex; i <= range.endIndex; i += 1) {
        const meta = skeletonBlocks[i];

        if (meta) blocks.push(meta);
      }
    }

    return Object.freeze({
      bottomSpacerHeight: range.bottomSpacerHeight,
      endIndex: range.endIndex,
      skeletonBlocks: Object.freeze(blocks),
      startIndex: range.startIndex,
      topSpacerHeight: range.topSpacerHeight,
      totalHeight: heightMap.totalHeight('flow'),
    });
  };

  const view: DocumentSkeletonView &
    Readonly<{
      markInvalidated: () => void;
      markRevoked: () => void;
    }> = Object.freeze({
    blocks: (
      query: DocumentBlockQuery,
      callOptions?: Readonly<{ signal?: AbortSignal }>
    ) => hydrateFromSources(query, callOptions?.signal),
    close: () => {
      if (closed) return;
      closed = true;
      status = 'closed';
      activeViewportIds = new Set();
      inFlightKnownHashCounts.clear();
      cacheClear();
      measuredHeightById.clear();
      unregisterGovernorPool?.();
      unregisterGovernorPool = null;
      notify();
      listeners.clear();
      options.onClose?.();
    },
    docId,
    getCachedBlock: (blockId: string): JsonNode | null =>
      blockCache.get(blockId)?.node ?? null,
    hydrateViewport: async (
      startY: number,
      endY: number,
      viewportOptions?: Readonly<{
        maxBytes?: number;
        overscanBlocks?: number;
        signal?: AbortSignal;
      }>
    ) => {
      const vp = visibleRange(
        startY,
        endY,
        viewportOptions?.overscanBlocks ?? 4
      );
      const nextPinned = new Set<string>();

      for (const meta of vp.skeletonBlocks) {
        nextPinned.add(meta.id);
      }
      // Establish new viewport pins before admitting new blocks so fresh viewport blocks never evict prematurely.
      activeViewportIds = nextPinned;

      if (blockCount === 0 || vp.endIndex < vp.startIndex) {
        return Object.freeze({
          blocks: Object.freeze([]),
          missingIds: Object.freeze([]),
          unchangedIds: Object.freeze([]),
          viewRevision,
        });
      }

      const range: DocumentBlockRange = {
        end: vp.endIndex + 1,
        start: vp.startIndex,
      };
      const pinnedIds = [...nextPinned];

      for (const id of pinnedIds) {
        inFlightKnownHashCounts.set(
          id,
          (inFlightKnownHashCounts.get(id) ?? 0) + 1
        );
      }
      try {
        return await hydrateFromSources(
          {
            ...(viewportOptions?.maxBytes === undefined
              ? {}
              : { maxBytes: viewportOptions.maxBytes }),
            range,
          },
          viewportOptions?.signal
        );
      } finally {
        for (const id of pinnedIds) {
          const nextCount = (inFlightKnownHashCounts.get(id) ?? 1) - 1;

          if (nextCount <= 0) {
            inFlightKnownHashCounts.delete(id);
          } else {
            inFlightKnownHashCounts.set(id, nextCount);
          }
        }
      }
    },
    loadMore: async (
      limit = pageLimit,
      callOptions?: Readonly<{ signal?: AbortSignal }>
    ): Promise<DocumentSkeleton | null> => {
      if (closed || status === 'revoked' || nextStart === undefined) {
        return null;
      }
      const startEpoch = revisionEpoch;
      const page = await primarySource.getDocumentSkeleton(docId, {
        expectedRevision: viewRevision,
        layoutKey,
        limit,
        signal: callOptions?.signal,
        start: nextStart,
      });

      if (isClosedOrRevoked() || revisionEpoch !== startEpoch) return null;
      if (!page) {
        status = 'revoked';
        activeViewportIds = new Set();
        cacheClear();
        measuredHeightById.clear();
        notify();

        return null;
      }
      applySkeletonPage(page, page.viewRevision !== viewRevision);
      notify();

      return page;
    },
    markInvalidated: () => {
      if (closed || status === 'revoked') return;
      revisionEpoch += 1;
      status = 'stale';
      activeViewportIds = new Set();
      // Evict cached blocks immediately so narrowed-lens invalidations never keep
      // removed blocks readable through getCachedBlock() before refresh().
      cacheClear();
      notify();
    },
    markRevoked: () => {
      if (closed) return;
      revisionEpoch += 1;
      status = 'revoked';
      activeViewportIds = new Set();
      inFlightKnownHashCounts.clear();
      cacheClear();
      measuredHeightById.clear();
      skeletonBlocks.length = 0;
      indexById.clear();
      blockCount = 0;
      nextStart = undefined;
      heightMap = createHeightMap([], { defaultBlockHeight });
      notify();
    },
    recordMeasuredHeights: async (
      hints: Readonly<Record<string, number>>
    ): Promise<number> => {
      if (closed || status === 'revoked') return 0;
      let updated = 0;
      const validHints: Record<string, number> = {};

      for (const [blockId, rawHeight] of Object.entries(hints)) {
        if (
          typeof rawHeight !== 'number' ||
          !Number.isFinite(rawHeight) ||
          rawHeight <= 0
        ) {
          continue;
        }
        const idx = indexById.get(blockId);

        if (idx === undefined) continue;
        const meta = skeletonBlocks[idx];

        if (!meta) continue;
        measuredHeightById.set(blockId, { hash: meta.hash, height: rawHeight });
        heightMap = heightMap.setMeasured(idx, syntheticKeyOf(blockId), {
          height: rawHeight,
        });
        validHints[blockId] = rawHeight;
        updated += 1;
      }

      if (updated > 0) {
        notify();
        const persistHints =
          localSource?.updateBlockHeightHints ??
          primarySource.updateBlockHeightHints;

        if (persistHints) {
          await persistHints(docId, layoutKey, validHints);
        }
      }

      return updated;
    },
    refresh: (callOptions?: Readonly<{ signal?: AbortSignal }>) =>
      refreshSkeleton(callOptions?.signal),
    skeletonBlockAt: (index: number): DocumentSkeletonBlock | null =>
      skeletonBlocks[index] ?? null,
    snapshot: buildSnapshot,
    subscribe: (listener: () => void) => {
      if (closed) return () => {};
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    visibleRange,
  });

  registerMemoryGovernorHost(view, {
    attach: (governor) => {
      nextSkeletonPoolSeq += 1;
      const poolId = `skeleton-view:${docId}:${nextSkeletonPoolSeq}`;
      const unregister = governor.registerPool({
        evictBytes: (targetBytes) => evictUnpinnedBytes(targetBytes),
        id: poolId,
        pinnedBytes: () => computePinnedBytes(),
        tier: 1,
        usedBytes: () => totalCachedBytes,
      });

      unregisterGovernorPool = unregister;

      return () => {
        unregister();
        if (unregisterGovernorPool === unregister) {
          unregisterGovernorPool = null;
        }
      };
    },
  });

  return view;
};
