import { canonicalJsonString } from '../../core/canonical-digest';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import { createSha256Hasher, sha256HexSync } from '../../core/sha256';
import { utf8ByteLength } from './chunking';

/** Default block count per skeleton page (keeps 1 page well under 256 KiB). */
export const DEFAULT_SKELETON_PAGE_LIMIT = 2000;

/** Hard upper bound on blocks returned in a single skeleton page. */
export const MAX_SKELETON_PAGE_LIMIT = 5000;

/** Default maximum byte budget for one hydrated block batch (256 KiB). */
export const DEFAULT_BLOCK_BATCH_MAX_BYTES = 256 * 1024;

/** Default estimated block height in px when no layout hint is persisted. */
export const DEFAULT_SKELETON_BLOCK_HEIGHT = 32;

/** Lightweight metadata entry for one top-level block in a `DocumentSkeleton`. */
export type DocumentSkeletonBlock = Readonly<{
  /** UTF-8 byte length of the canonical JSON representation of this block. */
  byteLength: number;
  /** Deterministic SHA-256 hex digest of this block's canonical JSON. */
  hash: string;
  /** Optional layout-scoped estimated height in pixels (`#17` HeightMap hint). */
  heightHint?: number;
  /** Stable block identifier (explicit `node.id` or deterministic fallback). */
  id: string;
  /** Element `type` (or `'text'` for bare text nodes). */
  type: string;
}>;

/** Lightweight paged skeleton of a document's top-level blocks bound to an authorized `viewRevision`. */
export type DocumentSkeleton = Readonly<{
  /** Total number of top-level blocks in the authorized document view. */
  blockCount: number;
  /** Top-level block descriptors for `[start, start + blocks.length)`. */
  blocks: readonly DocumentSkeletonBlock[];
  /** Next block offset to fetch when more skeleton pages remain. */
  nextStart?: number;
  /** Optional wire schema fingerprint of the document. */
  schema?: string;
  /** Zero-based starting block index of this page. */
  start: number;
  /** Opaque revision fencing skeleton pages and follow-up block hydration against view mutations. */
  viewRevision: string;
}>;

/** Half-open `[start, end)` top-level block index range. */
export type DocumentBlockRange = Readonly<{
  end: number;
  start: number;
}>;

/** Demand-driven block hydration query by index range or explicit block IDs. */
export type DocumentBlockQuery =
  | Readonly<{
      /** When supplied, mismatches against the current authorized view return `revisionMismatch: true`. */
      expectedRevision?: string;
      /** Locally cached `{ [blockId]: hash }` entries that need not be retransmitted when unchanged. */
      knownHashes?: Readonly<Record<string, string>>;
      /** Soft byte budget per batch; at least one block is always returned at block boundaries. */
      maxBytes?: number;
      /** Half-open `[start, end)` top-level block index range. */
      range: DocumentBlockRange;
    }>
  | Readonly<{
      /** Explicit block IDs to hydrate in request order. */
      blockIds: readonly string[];
      /** When supplied, mismatches against the current authorized view return `revisionMismatch: true`. */
      expectedRevision?: string;
      /** Locally cached `{ [blockId]: hash }` entries that need not be retransmitted when unchanged. */
      knownHashes?: Readonly<Record<string, string>>;
      /** Soft byte budget per batch; at least one block is always returned at block boundaries. */
      maxBytes?: number;
    }>;

/** Single hydrated top-level document block. */
export type HydratedDocumentBlock = Readonly<{
  /** Deterministic SHA-256 hex digest matching `DocumentSkeletonBlock.hash`. */
  hash: string;
  /** Block ID matching `DocumentSkeletonBlock.id`. */
  id: string;
  /** Zero-based index within the authorized document's top-level `children`. */
  index: number;
  /** Full canonical block node payload. */
  node: JsonNode;
}>;

/** Result of hydrating a requested range or set of block IDs. */
export type DocumentBlockBatch = Readonly<{
  /** Hydrated blocks transmitted in this batch. */
  blocks: readonly HydratedDocumentBlock[];
  /** Requested block IDs not present in the authorized view (zero existence oracle). */
  missingIds: readonly string[];
  /** Next block index to request when `maxBytes` split a range batch at a block boundary. */
  nextIndex?: number;
  /** Set when `expectedRevision` did not match the authorized view's current `viewRevision`. */
  revisionMismatch?: true;
  /** Requested block IDs whose `knownHashes` matched the authorized view and were skipped. */
  unchangedIds: readonly string[];
  /** Authorized `viewRevision` this batch was served from. */
  viewRevision: string;
}>;

/** Options for `extractDocumentSkeleton`. */
export type ExtractDocumentSkeletonOptions = Readonly<{
  /** Optional layout-scoped persisted height hints keyed by block ID. */
  heightHints?: Readonly<Record<string, number>>;
  /** Maximum blocks to return in this page (default `2000`, max `5000`). */
  limit?: number;
  /** Optional schema fingerprint to record on the skeleton. */
  schema?: string;
  /** Zero-based starting block offset (default `0`). */
  start?: number;
}>;

type BlockMemoEntry = Readonly<{
  byteLength: number;
  hash: string;
}>;

// Per-node memo keeps repeated skeleton extraction O(1) per mutated block on 50k-block docs.
const blockHashMemo = new WeakMap<object, BlockMemoEntry>();

const measureAndHashBlock = (node: JsonNode): BlockMemoEntry => {
  const cached = blockHashMemo.get(node);

  if (cached) return cached;
  const serialized = canonicalJsonString(node);
  const entry: BlockMemoEntry = Object.freeze({
    byteLength: utf8ByteLength(serialized),
    hash: sha256HexSync(serialized),
  });

  blockHashMemo.set(node, entry);

  return entry;
};

/** Computes the deterministic SHA-256 hex digest of one canonical top-level block. */
export const hashDocumentBlock = (node: JsonNode): string =>
  measureAndHashBlock(node).hash;

/** Resolves a stable block identifier for a top-level node (distinct from runtime `NodeKey`). */
const resolveSkeletonBlockId = (
  node: JsonNode,
  index: number,
  hash: string
): string => {
  if (
    isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
  ) {
    return node.id;
  }

  return `__idx_${index}_${hash.slice(0, 8)}`;
};

const blockTypeOf = (node: JsonNode): string =>
  isElementNode(node) && typeof node.type === 'string' && node.type.length > 0
    ? node.type
    : 'text';

/** Internal pre-indexed block representation cached per authorized server view for O(K) slicing. */
export type IndexedDocumentBlocks = Readonly<{
  blockCount: number;
  blocks: readonly DocumentSkeletonBlock[];
  byId: ReadonlyMap<string, number>;
  nodes: readonly JsonNode[];
  schema?: string;
  viewRevision: string;
}>;

/**
 * Builds an indexed, memoized skeleton + block lookup table bound to an opaque `viewRevision`.
 * Internal `revisionContext` lets `SyncServer` / `WorkspaceSyncServer` bind `viewRevision`
 * to room epoch, projection identity, and schema without exposing caller-forged revisions.
 */
export const buildIndexedDocumentBlocks = (
  document: JsonEditorValue,
  options?: Readonly<{
    heightHints?: Readonly<Record<string, number>>;
    revisionContext?: string;
    schema?: string;
  }>
): IndexedDocumentBlocks => {
  const nodes = document.children;
  const blockCount = nodes.length;
  const blocks: DocumentSkeletonBlock[] = [];
  const byId = new Map<string, number>();
  const hasher = createSha256Hasher();
  const hints = options?.heightHints;

  hasher.update(options?.revisionContext ?? 'doc');
  hasher.update('\u0000');
  hasher.update(options?.schema ?? '');
  hasher.update('\u0000');
  hasher.update(String(blockCount));

  for (let i = 0; i < blockCount; i += 1) {
    const node = nodes[i];
    const { byteLength, hash } = measureAndHashBlock(node);
    const id = resolveSkeletonBlockId(node, i, hash);
    const type = blockTypeOf(node);
    const rawHint = hints?.[id];
    const heightHint =
      typeof rawHint === 'number' && Number.isFinite(rawHint) && rawHint > 0
        ? rawHint
        : undefined;

    byId.set(id, i);
    hasher.update('\u0000');
    hasher.update(id);
    hasher.update(':');
    hasher.update(type);
    hasher.update(':');
    hasher.update(hash);

    blocks.push(
      heightHint === undefined
        ? Object.freeze({ byteLength, hash, id, type })
        : Object.freeze({ byteLength, hash, heightHint, id, type })
    );
  }

  return Object.freeze({
    blockCount,
    blocks: Object.freeze(blocks),
    byId,
    nodes,
    ...(options?.schema === undefined ? {} : { schema: options.schema }),
    viewRevision: hasher.digestHex(),
  });
};

export const pageIndexedSkeleton = (
  indexed: IndexedDocumentBlocks,
  options?: Readonly<{
    heightHints?: Readonly<Record<string, number>>;
    limit?: number;
    start?: number;
  }>
): DocumentSkeleton => {
  const start =
    options?.start !== undefined &&
    Number.isSafeInteger(options.start) &&
    options.start >= 0
      ? Math.min(options.start, indexed.blockCount)
      : 0;
  const rawLimit =
    options?.limit !== undefined &&
    Number.isSafeInteger(options.limit) &&
    options.limit > 0
      ? Math.min(options.limit, MAX_SKELETON_PAGE_LIMIT)
      : DEFAULT_SKELETON_PAGE_LIMIT;
  const end = Math.min(indexed.blockCount, start + rawLimit);
  const hints = options?.heightHints;
  const slice = indexed.blocks.slice(start, end).map((block) => {
    const rawHint = hints?.[block.id];

    if (
      typeof rawHint === 'number' &&
      Number.isFinite(rawHint) &&
      rawHint > 0 &&
      block.heightHint !== rawHint
    ) {
      return Object.freeze({ ...block, heightHint: rawHint });
    }

    return block;
  });

  return Object.freeze({
    blockCount: indexed.blockCount,
    blocks: Object.freeze(slice),
    ...(end < indexed.blockCount ? { nextStart: end } : {}),
    ...(indexed.schema === undefined ? {} : { schema: indexed.schema }),
    start,
    viewRevision: indexed.viewRevision,
  });
};

/**
 * Extracts a lightweight, paged `DocumentSkeleton` from a canonical document value
 * with deterministic per-block SHA-256 hashes and an opaque `viewRevision`.
 */
export const extractDocumentSkeleton = (
  document: JsonEditorValue,
  options?: ExtractDocumentSkeletonOptions
): DocumentSkeleton => {
  const indexed = buildIndexedDocumentBlocks(document, {
    heightHints: options?.heightHints,
    schema: options?.schema,
  });

  return pageIndexedSkeleton(indexed, {
    limit: options?.limit,
    start: options?.start,
  });
};

/**
 * Slices hydrated blocks from a pre-indexed authorized document view, applying
 * `expectedRevision` fencing, `knownHashes` skipping, and block-boundary `maxBytes`
 * paging (always returning at least one block when a requested block exists).
 */
export const sliceIndexedDocumentBlocks = (
  indexed: IndexedDocumentBlocks,
  query: DocumentBlockQuery
): DocumentBlockBatch => {
  if (
    query.expectedRevision !== undefined &&
    query.expectedRevision !== indexed.viewRevision
  ) {
    return Object.freeze({
      blocks: Object.freeze([]),
      missingIds: Object.freeze([]),
      revisionMismatch: true as const,
      unchangedIds: Object.freeze([]),
      viewRevision: indexed.viewRevision,
    });
  }

  const maxBytes =
    query.maxBytes !== undefined &&
    Number.isSafeInteger(query.maxBytes) &&
    query.maxBytes > 0
      ? query.maxBytes
      : DEFAULT_BLOCK_BATCH_MAX_BYTES;
  const known = query.knownHashes;
  const blocks: HydratedDocumentBlock[] = [];
  const unchangedIds: string[] = [];
  const missingIds: string[] = [];
  let bytesUsed = 0;
  let nextIndex: number | undefined;

  if ('range' in query) {
    const start = Math.max(
      0,
      Math.min(indexed.blockCount, Math.floor(query.range.start))
    );
    const end = Math.max(
      start,
      Math.min(indexed.blockCount, Math.floor(query.range.end))
    );

    for (let i = start; i < end; i += 1) {
      const meta = indexed.blocks[i];

      if (known && known[meta.id] === meta.hash) {
        unchangedIds.push(meta.id);
        continue;
      }

      if (blocks.length > 0 && bytesUsed + meta.byteLength > maxBytes) {
        nextIndex = i;
        break;
      }

      blocks.push(
        Object.freeze({
          hash: meta.hash,
          id: meta.id,
          index: i,
          node: indexed.nodes[i],
        })
      );
      bytesUsed += meta.byteLength;
    }
  } else {
    const seen = new Set<string>();

    for (const id of query.blockIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const index = indexed.byId.get(id);

      if (index === undefined) {
        missingIds.push(id);
        continue;
      }
      const meta = indexed.blocks[index];

      if (known && known[id] === meta.hash) {
        unchangedIds.push(id);
        continue;
      }

      if (blocks.length > 0 && bytesUsed + meta.byteLength > maxBytes) {
        break;
      }

      blocks.push(
        Object.freeze({
          hash: meta.hash,
          id: meta.id,
          index,
          node: indexed.nodes[index],
        })
      );
      bytesUsed += meta.byteLength;
    }
  }

  return Object.freeze({
    blocks: Object.freeze(blocks),
    missingIds: Object.freeze(missingIds),
    ...(nextIndex === undefined ? {} : { nextIndex }),
    unchangedIds: Object.freeze(unchangedIds),
    viewRevision: indexed.viewRevision,
  });
};
