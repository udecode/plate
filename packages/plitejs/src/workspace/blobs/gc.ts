import type { EditorDocumentValue } from '../../interfaces/editor';
import type { DocId, Workspace } from '../types';
import {
  type BlobGcReport,
  type BlobStore,
  BlobStoreError,
  type BlobSyncReport,
  type BlobUri,
} from './types';
import { extractBlobUrisFromText } from './uri';

/**
 * Iteratively walks all four `EditorDocumentValue` fields (`children`, `roots`, `records`, `meta`)
 * with cycle protection and extracts every canonical `blob:<sha256>` URI found in string values.
 */
export const scanDocumentBlobRefs = (
  document: EditorDocumentValue
): ReadonlySet<BlobUri> => {
  const found = new Set<BlobUri>();
  const visited = new WeakSet<object>();
  const stack: unknown[] = [
    document.children,
    document.roots,
    document.records,
    document.meta,
  ];

  while (stack.length > 0) {
    const current = stack.pop();

    if (typeof current === 'string') {
      extractBlobUrisFromText(current, found);
      continue;
    }
    if (current === null || typeof current !== 'object') {
      continue;
    }
    if (visited.has(current)) {
      continue;
    }
    visited.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        stack.push(item);
      }
      continue;
    }

    const record = current as Record<string, unknown>;

    for (const key of Object.keys(record)) {
      stack.push(record[key]);
    }
  }

  return found;
};

/** Options for fail-closed local workspace blob garbage collection. */
export type CollectWorkspaceBlobGarbageOptions = Readonly<{
  /**
   * When `false` (default), throws `BlobStoreError('incomplete-coverage')` if any known document
   * in `workspace.list()` returns `null` from `readDocument()`, preventing Shape/cold-doc data loss.
   */
  allowPartialCoverage?: boolean;
  blobs: BlobStore;
  extraRoots?: Iterable<BlobUri>;
  gracePeriodMs?: number;
  now?: () => number;
  workspace: Workspace<any>;
}>;

/**
 * Collects unreferenced local blobs across a `#6` `Workspace`, failing closed when any known
 * document body cannot be read unless `allowPartialCoverage: true` is explicitly passed.
 */
export const collectWorkspaceBlobGarbage = async (
  options: CollectWorkspaceBlobGarbageOptions
): Promise<BlobGcReport> => {
  const liveRefs = new Set<BlobUri>();

  if (options.extraRoots) {
    for (const uri of options.extraRoots) {
      liveRefs.add(uri);
    }
  }

  const summaries = options.workspace.list();
  const missingDocIds: DocId[] = [];
  const docHoldBlobUris = new Map<string, ReadonlySet<BlobUri>>();

  for (const summary of summaries) {
    const doc = await options.workspace.readDocument(summary.id);

    if (doc === null) {
      missingDocIds.push(summary.id);
      continue;
    }
    const refs = scanDocumentBlobRefs(doc);

    docHoldBlobUris.set(summary.id, refs);
    for (const uri of refs) {
      liveRefs.add(uri);
    }
  }

  if (missingDocIds.length > 0 && !options.allowPartialCoverage) {
    throw new BlobStoreError(
      'incomplete-coverage',
      `Cannot safely run local blob GC: ${missingDocIds.length} workspace document(s) are not locally loaded (${missingDocIds.slice(0, 3).join(', ')}).`
    );
  }

  return options.blobs.collectGarbage({
    ...(missingDocIds.length === 0 ? { docHoldBlobUris } : {}),
    gracePeriodMs: options.gracePeriodMs,
    liveRefs,
    now: options.now,
  });
};

/** Options for ref-driven `#6` workspace blob synchronization. */
export type SyncWorkspaceBlobsOptions = Readonly<{
  /**
   * Optional per-document egress gate (for example `#8` `CloudSafe` / transport block checks).
   * Documents for which `authorizeDoc(docId)` returns `false` are excluded from `pushRefs`
   * so blobs referenced only by private documents never leave the device.
   */
  authorizeDoc?: (docId: DocId) => boolean | Promise<boolean>;
  blobs: BlobStore;
  /** Also pull missing remote blobs referenced by authorized workspace documents. */
  pull?: boolean;
  signal?: AbortSignal;
  workspace: Workspace<any>;
}>;

/**
 * Synchronizes blobs referenced by authorized `#6` workspace documents.
 * Excludes any document denied by `authorizeDoc` so private/local-only attachments never egress.
 */
export const syncWorkspaceBlobs = async (
  options: SyncWorkspaceBlobsOptions
): Promise<BlobSyncReport> => {
  const pushRefs = new Set<BlobUri>();
  const pullRefs = new Set<BlobUri>();
  const summaries = options.workspace.list();

  for (const summary of summaries) {
    if (options.signal?.aborted) {
      throw new BlobStoreError('aborted', 'Workspace blob sync was aborted.', {
        cause: options.signal.reason,
      });
    }
    const allowed = options.authorizeDoc
      ? await options.authorizeDoc(summary.id)
      : true;

    if (!allowed) continue;

    const doc = await options.workspace.readDocument(summary.id);

    if (doc === null) continue;

    for (const uri of scanDocumentBlobRefs(doc)) {
      const localManifest = await options.blobs.stat(uri, {
        fetchRemote: false,
        signal: options.signal,
      });

      if (localManifest) {
        pushRefs.add(uri);
      } else if (options.pull) {
        pullRefs.add(uri);
      }
    }
  }

  return options.blobs.sync({
    pullRefs: options.pull ? pullRefs : undefined,
    pushRefs,
    signal: options.signal,
    skipSynced: true,
  });
};
