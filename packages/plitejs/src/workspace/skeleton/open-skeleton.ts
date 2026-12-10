import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import {
  buildIndexedDocumentBlocks,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../../sync/wire/skeleton';
import { assertClosedWorkspaceOptions, WorkspaceError } from '../errors';
import type { DocId, DocUrl, Workspace } from '../types';
import { resolveDocIdInput } from '../url';
import { OPEN_SKELETON_ALLOWED_KEYS, toAbortError } from '../workspace-helpers';
import { getWorkspaceHost, type InternalSkeletonView } from '../workspace-host';
import type {
  DocumentBlockSource,
  DocumentSkeletonView,
  OpenDocumentSkeletonOptions,
} from './skeleton-types';
import { createDocumentSkeletonView } from './skeleton-view';

/**
 * Opens a lightweight, demand-driven read-only `DocumentSkeletonView` handle
 * backed by `#17` `HeightMap` viewport mapping, LRU block caching,
 * optional local `#9` SQLite `localSource`, and remote `#6` block hydration.
 */
export const openDocumentSkeleton = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  idOrUrl: DocId | DocUrl,
  openOpts?: OpenDocumentSkeletonOptions
): Promise<DocumentSkeletonView | null> => {
  const host = getWorkspaceHost<TEditor>(workspace);

  if (!host) {
    throw new WorkspaceError(
      'invalid-argument',
      'openDocumentSkeleton requires a Workspace created by createWorkspace() or openWorkspace().'
    );
  }
  const skelHost = host.skeleton;

  skelHost.assertAlive();
  assertClosedWorkspaceOptions(
    openOpts,
    OPEN_SKELETON_ALLOWED_KEYS,
    'openDocumentSkeleton'
  );
  if (openOpts?.signal?.aborted) {
    throw toAbortError(openOpts.signal, 'openDocumentSkeleton aborted.');
  }

  const docId = resolveDocIdInput(idOrUrl);
  const localSource = openOpts?.localSource;
  const hasTransport = skelHost.hasTransport();
  const remoteSource: DocumentBlockSource = skelHost.createRemoteSource();

  const localFallbackSource: DocumentBlockSource = {
    getDocumentSkeleton: async (targetDocId, reqOpts) => {
      if (skelHost.isDestroyed()) return null;
      const doc = await workspace.readDocument(targetDocId);

      if (!doc || skelHost.isDestroyed()) return null;
      const indexed = buildIndexedDocumentBlocks(doc, {
        revisionContext: `local:${targetDocId}`,
      });

      return pageIndexedSkeleton(indexed, {
        limit: reqOpts?.limit,
        start: reqOpts?.start,
      });
    },
    hydrateBlocks: async (targetDocId, query) => {
      if (skelHost.isDestroyed()) return null;
      const doc = await workspace.readDocument(targetDocId);

      if (!doc || skelHost.isDestroyed()) return null;
      const indexed = buildIndexedDocumentBlocks(doc, {
        revisionContext: `local:${targetDocId}`,
      });

      return sliceIndexedDocumentBlocks(indexed, query);
    },
  };

  const primarySource = hasTransport
    ? remoteSource
    : (localSource ?? localFallbackSource);

  let registered: InternalSkeletonView | null = null;

  skelHost.beginOpen(docId);
  try {
    let initialSkeleton = await primarySource.getDocumentSkeleton(docId, {
      layoutKey: openOpts?.layoutKey,
      limit: openOpts?.limit,
      signal: openOpts?.signal,
      start: openOpts?.start,
    });
    let resolvedPrimary = primarySource;

    if (!initialSkeleton && !hasTransport && localSource) {
      initialSkeleton = await localFallbackSource.getDocumentSkeleton(docId, {
        layoutKey: openOpts?.layoutKey,
        limit: openOpts?.limit,
        signal: openOpts?.signal,
        start: openOpts?.start,
      });
      resolvedPrimary = localFallbackSource;
    }

    if (!initialSkeleton || skelHost.isDestroyed()) return null;

    const view = createDocumentSkeletonView({
      defaultBlockHeight: openOpts?.defaultBlockHeight,
      docId,
      initialSkeleton,
      layoutKey: openOpts?.layoutKey,
      localSource:
        localSource && resolvedPrimary !== localSource
          ? localSource
          : undefined,
      maxCachedBlocks: openOpts?.maxCachedBlocks,
      onClose: () => {
        if (!registered) return;
        skelHost.unregisterView(docId, registered);
      },
      pageLimit: openOpts?.limit,
      primarySource: resolvedPrimary,
    });

    registered = view;
    skelHost.registerView(docId, view);

    return view;
  } finally {
    skelHost.endOpen(docId, registered !== null, hasTransport);
  }
};
