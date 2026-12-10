import type { JsonNode } from '../../core/change/tokens';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeleton,
  DocumentSkeletonBlock,
} from '../../sync/wire/skeleton';
import type { DocId } from '../types';

/**
 * Structural block/skeleton cache source implemented by `#9` `WorkspaceQueryStore`
 * and accepted by `openDocumentSkeleton(workspace, idOrUrl, { localSource })` with zero module cycle.
 */
export type DocumentBlockSource = Readonly<{
  getDocumentSkeleton: (
    docId: DocId,
    options?: Readonly<{
      expectedRevision?: string;
      layoutKey?: string;
      limit?: number;
      signal?: AbortSignal;
      start?: number;
    }>
  ) => Promise<DocumentSkeleton | null>;
  hydrateBlocks: (
    docId: DocId,
    query: DocumentBlockQuery,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentBlockBatch | null>;
  updateBlockHeightHints?: (
    docId: DocId,
    layoutKey: string,
    hints: Readonly<Record<string, number>>
  ) => Promise<number>;
}>;

/** Options for `openDocumentSkeleton`. */
export type OpenDocumentSkeletonOptions = Readonly<{
  /** Fallback estimated height in pixels when no measured hint exists (default `32`). */
  defaultBlockHeight?: number;
  /** Layout bucket key isolating persisted `#17` height hints per viewport width/layout (default `'default'`). */
  layoutKey?: string;
  /** Maximum skeleton blocks loaded per page (default `2000`). */
  limit?: number;
  /** Optional local block cache (such as `#9` `WorkspaceQueryStore`) queried before remote fetch. */
  localSource?: DocumentBlockSource;
  /** Maximum hydrated block nodes retained in this view's LRU cache (default `512`). */
  maxCachedBlocks?: number;
  signal?: AbortSignal;
  /** Initial starting block offset (default `0`). */
  start?: number;
}>;

/** Viewport geometry computed by `DocumentSkeletonView.visibleRange`. */
export type DocumentSkeletonViewport = Readonly<{
  bottomSpacerHeight: number;
  endIndex: number;
  skeletonBlocks: readonly DocumentSkeletonBlock[];
  startIndex: number;
  topSpacerHeight: number;
  totalHeight: number;
}>;

/** Immutable `useSyncExternalStore` snapshot for `DocumentSkeletonView`. */
export type DocumentSkeletonViewSnapshot = Readonly<{
  blockCount: number;
  cachedBlockCount: number;
  docId: DocId;
  loadedSkeletonCount: number;
  nextStart?: number;
  schema?: string;
  status: 'closed' | 'ready' | 'revoked' | 'stale';
  totalHeight: number;
  viewRevision: string;
}>;

/** Live read-only handle for incremental skeleton loading and demand-driven block hydration. */
export type DocumentSkeletonView = Readonly<{
  /** Hydrates a block index range or explicit block IDs, skipping unchanged cached blocks. */
  blocks: (
    query: DocumentBlockQuery,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentBlockBatch | null>;
  close: () => void;
  readonly docId: DocId;
  /** Reads a previously hydrated block from this view's LRU cache synchronously. */
  getCachedBlock: (blockId: string) => JsonNode | null;
  /** Hydrates blocks intersecting `[startY, endY]` using the private `#17` `HeightMap`. */
  hydrateViewport: (
    startY: number,
    endY: number,
    options?: Readonly<{
      maxBytes?: number;
      overscanBlocks?: number;
      signal?: AbortSignal;
    }>
  ) => Promise<DocumentBlockBatch | null>;
  /** Loads the next unloaded skeleton page starting at `nextStart`. */
  loadMore: (
    limit?: number,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentSkeleton | null>;
  /** Updates private `#17` height measurements and persists them to `localSource` under `layoutKey`. */
  recordMeasuredHeights: (
    hints: Readonly<Record<string, number>>
  ) => Promise<number>;
  /** Refreshes the skeleton from the authoritative source after staleness or revision drift. */
  refresh: (
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocumentSkeleton | null>;
  /** Returns loaded skeleton metadata at `index`, or `null` if not yet paged in. */
  skeletonBlockAt: (index: number) => DocumentSkeletonBlock | null;
  snapshot: () => DocumentSkeletonViewSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Computes O(log N) visible block indices and spacer heights for `[startY, endY]`. */
  visibleRange: (
    startY: number,
    endY: number,
    overscanBlocks?: number
  ) => DocumentSkeletonViewport;
}>;
