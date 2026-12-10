import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  Descendant,
  Editor,
  EditorDocumentValue,
  Element,
  NamedRootKey,
  RootKey,
} from '../../index';
import { ElementApi } from '../../index';
import { MAIN_ROOT_KEY } from '../../internal/root-location';
import {
  type CompiledSearchQuery,
  compileSearchQuery,
  createSearchCursor,
  DEFAULT_MAX_MATCHES_PER_RUN,
  getCompiledQueryInternal,
  iterateNodeTextMatches,
  matchNodes,
  type SearchOptions,
} from '../../search/internal-bridge';
import {
  createMultiBuffer,
  type ExcerptInput,
} from '../multibuffer/multibuffer';
import { openDocumentSkeleton } from '../skeleton/open-skeleton';
import type { DocId, Workspace } from '../types';
import { getWorkspaceHost } from '../workspace-host';
import {
  assertNotAborted,
  composeOptionalLenses,
  DEFAULT_SKELETON_BATCH_SIZE,
  isPersistedBlockId,
  projectColdDocumentWithLens,
  resolveCandidateDocIds,
  SearchRevisionMismatchError,
  type SkeletonBlockSource,
  type SkeletonSearchCursorOptions,
  type SkeletonSearchMatch,
  type WorkspaceSearchHit,
  type WorkspaceSearchMultiBufferOptions,
  type WorkspaceSearchMultiBufferResult,
  type WorkspaceSearchOptions,
  type WorkspaceSearchQuery,
} from './search-types';

export {
  SearchRevisionMismatchError,
  type SkeletonBlockSource,
  type SkeletonSearchCursorOptions,
  type SkeletonSearchMatch,
  type StructuralNodeEdit,
  type WorkspaceReplaceDocOutcome,
  type WorkspaceReplaceDocStatus,
  type WorkspaceReplaceOptions,
  type WorkspaceReplaceResult,
  type WorkspaceReplaceSpec,
  type WorkspaceSearchHit,
  type WorkspaceSearchMultiBufferOptions,
  type WorkspaceSearchMultiBufferResult,
  type WorkspaceSearchOptions,
  type WorkspaceSearchPrefilter,
  type WorkspaceSearchQuery,
} from './search-types';

/**
 * Stream literal, whole-word, or regular-expression matches across a `#27` `DocumentSkeletonView`
 * in bounded block batches without hydrating the entire document into RAM.
 * Emits main-root coordinates `[blockIndex, ...inBlockPath]` and fails closed with
 * `SearchRevisionMismatchError` on `null`/drifted/revoked revisions.
 *
 * @yields {SkeletonSearchMatch} Matches discovered in each hydrated block batch.
 */
export async function* createSkeletonSearchCursor(
  source: SkeletonBlockSource,
  query: CompiledSearchQuery | string,
  options?: SkeletonSearchCursorOptions & SearchOptions
): AsyncIterableIterator<SkeletonSearchMatch> {
  assertNotAborted(options?.signal);
  const compiled = getCompiledQueryInternal(query, options);

  if (compiled.isEmpty) return;

  const limit = options?.limit ?? Number.POSITIVE_INFINITY;

  if (limit <= 0) return;

  const initialSnap = source.snapshot();

  if (
    initialSnap.viewRevision === null ||
    initialSnap.status === 'revoked' ||
    initialSnap.status === 'closed'
  ) {
    throw new SearchRevisionMismatchError(
      initialSnap.viewRevision ?? '<uninitialized>',
      initialSnap.viewRevision,
      'Cannot stream search over a skeleton with null, revoked, or closed revision.'
    );
  }

  const pinnedRevision = initialSnap.viewRevision;
  const startBlock = Math.max(0, options?.startBlock ?? 0);
  const endBlock = Math.min(
    initialSnap.blockCount,
    options?.endBlock ?? initialSnap.blockCount
  );

  if (startBlock >= endBlock) return;

  const batchSize = Math.max(
    1,
    options?.batchSize ?? DEFAULT_SKELETON_BATCH_SIZE
  );
  const maxMatchesPerRun =
    options?.maxMatchesPerRun ?? DEFAULT_MAX_MATCHES_PER_RUN;

  const assertRevisionCurrent = (): void => {
    assertNotAborted(options?.signal);
    const snap = source.snapshot();

    if (
      snap.status === 'revoked' ||
      snap.status === 'closed' ||
      snap.viewRevision !== pinnedRevision
    ) {
      throw new SearchRevisionMismatchError(pinnedRevision, snap.viewRevision);
    }
  };

  let cursor = startBlock;
  let yielded = 0;

  while (cursor < endBlock) {
    assertRevisionCurrent();
    const batchEnd = Math.min(endBlock, cursor + batchSize);
    const batch = await source.blocks(
      {
        expectedRevision: pinnedRevision,
        ...(options?.maxBatchBytes !== undefined
          ? { maxBytes: options.maxBatchBytes }
          : {}),
        range: { end: batchEnd, start: cursor },
      },
      options?.signal ? { signal: options.signal } : undefined
    );

    assertRevisionCurrent();

    if (
      batch === null ||
      batch.revisionMismatch ||
      batch.viewRevision !== pinnedRevision
    ) {
      throw new SearchRevisionMismatchError(
        pinnedRevision,
        batch?.viewRevision ?? null
      );
    }

    const hydratedByIndex = new Map<
      number,
      Readonly<{ id: string; node: Descendant }>
    >();

    for (const item of batch.blocks) {
      hydratedByIndex.set(item.index, {
        id: item.id,
        node: item.node as unknown as Descendant,
      });
    }

    if (batch.unchangedIds && batch.unchangedIds.length > 0) {
      const missingIds: string[] = [];
      const indexById = new Map<string, number>();
      const effectiveEnd =
        batch.nextIndex !== undefined
          ? Math.min(batchEnd, batch.nextIndex)
          : batchEnd;

      for (let idx = cursor; idx < effectiveEnd; idx += 1) {
        const meta = source.skeletonBlockAt(idx);

        if (meta) indexById.set(meta.id, idx);
      }

      for (const unchangedId of batch.unchangedIds) {
        const idx = indexById.get(unchangedId);

        if (idx === undefined || hydratedByIndex.has(idx)) continue;
        const cached = source.getCachedBlock(unchangedId);

        if (cached) {
          hydratedByIndex.set(idx, {
            id: unchangedId,
            node: cached as Descendant,
          });
        } else {
          missingIds.push(unchangedId);
        }
      }

      if (missingIds.length > 0) {
        const refetched = await source.blocks(
          {
            blockIds: missingIds,
            expectedRevision: pinnedRevision,
          },
          options?.signal ? { signal: options.signal } : undefined
        );

        assertRevisionCurrent();
        if (
          refetched === null ||
          refetched.revisionMismatch ||
          refetched.viewRevision !== pinnedRevision
        ) {
          throw new SearchRevisionMismatchError(
            pinnedRevision,
            refetched?.viewRevision ?? null
          );
        }
        for (const item of refetched.blocks) {
          hydratedByIndex.set(item.index, {
            id: item.id,
            node: item.node as unknown as Descendant,
          });
        }
      }
    }

    const sortedIndexes = [...hydratedByIndex.keys()].sort((a, b) => a - b);

    for (const blockIndex of sortedIndexes) {
      assertRevisionCurrent();
      const entry = hydratedByIndex.get(blockIndex);

      if (!entry) continue;

      for (const match of iterateNodeTextMatches(
        entry.node,
        [blockIndex],
        compiled,
        {
          blockId: entry.id,
          blockIndex,
          maxMatchesPerRun,
          root: MAIN_ROOT_KEY,
          schema: options?.schema,
        }
      )) {
        assertRevisionCurrent();
        yield {
          blockId: entry.id,
          blockIndex,
          ...(match.groups !== undefined ? { groups: match.groups } : {}),
          ...(match.namedGroups !== undefined
            ? { namedGroups: match.namedGroups }
            : {}),
          range: match.range,
          text: match.text,
          viewRevision: pinnedRevision,
        };
        yielded += 1;
        if (yielded >= limit) return;
      }
    }

    if (batch.nextIndex !== undefined && batch.nextIndex > cursor) {
      cursor = batch.nextIndex;
    } else if (batchEnd > cursor) {
      cursor = batchEnd;
    } else {
      break;
    }
  }
}

const iterateDocumentValueRoots = (
  doc: EditorDocumentValue
): ReadonlyArray<
  Readonly<{ children: readonly Descendant[]; root: RootKey }>
> => {
  const roots: Array<
    Readonly<{ children: readonly Descendant[]; root: RootKey }>
  > = [{ children: doc.children, root: MAIN_ROOT_KEY }];

  if (doc.roots) {
    for (const [rootKey, children] of Object.entries(doc.roots)) {
      if (Array.isArray(children)) {
        roots.push({
          children: children as readonly Descendant[],
          root: rootKey,
        });
      }
    }
  }

  return roots;
};

/**
 * Stream literal, whole-word, regex, or structural `NodePattern` matches across a `#6` `Workspace`.
 * Enforces `#4`/`#13` `EditorLens` confinement uniformly across open docs and cold/evicted docs,
 * supports optional `#27` skeleton streaming, and gates FTS5 prefiltering strictly to sound supersets.
 *
 * @yields {WorkspaceSearchHit} Matches in workspace document order.
 */
export async function* searchWorkspace<
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  queryInput: WorkspaceSearchQuery | string,
  options?: WorkspaceSearchOptions
): AsyncIterableIterator<WorkspaceSearchHit> {
  assertNotAborted(options?.signal);

  const query: WorkspaceSearchQuery =
    typeof queryInput === 'string'
      ? { kind: 'text', query: queryInput }
      : queryInput;

  if (query.kind === 'text' && query.query.length === 0) return;

  const limit = options?.limit ?? Number.POSITIVE_INFINITY;
  const limitPerDoc = options?.limitPerDoc ?? Number.POSITIVE_INFINITY;

  if (limit <= 0 || limitPerDoc <= 0) return;

  const compiledText =
    query.kind === 'text'
      ? compileSearchQuery(query.query, query.options)
      : null;

  const host = getWorkspaceHost(workspace);
  const startGrantGen = host?.getGrantGeneration();
  const isGrantChanged = (): boolean =>
    startGrantGen !== undefined && host?.getGrantGeneration() !== startGrantGen;
  const candidateIds = await resolveCandidateDocIds(workspace, query, options);

  if (isGrantChanged()) return;
  let totalYielded = 0;

  for (const docId of candidateIds) {
    assertNotAborted(options?.signal);
    if (isGrantChanged()) return;
    const handle = workspace.doc(docId);
    const handleLens = host?.getHandleLens(docId);
    const effectiveLens = composeOptionalLenses(handleLens, options?.lens);
    let docYielded = 0;

    if (handle?.editor()) {
      const readEditor = (options?.lens
        ? handle.view(options.lens)
        : handle.view()) as unknown as Editor;

      if (query.kind === 'text' && compiledText) {
        for (const match of createSearchCursor(readEditor, compiledText, {
          allRoots: true,
          contentOnly: options?.contentOnly,
          limit: Math.min(limit - totalYielded, limitPerDoc - docYielded),
          signal: options?.signal,
        })) {
          yield {
            ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
            blockIndex: match.blockIndex,
            docId,
            kind: 'text',
            range: match.range,
            ...(match.root !== undefined ? { root: match.root } : {}),
            textMatch: match,
          };
          docYielded += 1;
          totalYielded += 1;
          if (totalYielded >= limit || docYielded >= limitPerDoc) break;
        }
      } else if (query.kind === 'pattern') {
        for (const match of matchNodes(readEditor, query.pattern, {
          allRoots: true,
          limit: Math.min(limit - totalYielded, limitPerDoc - docYielded),
          signal: options?.signal,
        })) {
          yield {
            ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
            blockIndex: match.blockIndex,
            docId,
            kind: 'pattern',
            patternMatch: match,
            range: match.range,
            ...(match.root !== undefined ? { root: match.root } : {}),
          };
          docYielded += 1;
          totalYielded += 1;
          if (totalYielded >= limit || docYielded >= limitPerDoc) break;
        }
      }

      if (totalYielded >= limit) return;
      continue;
    }

    // Cold/evicted doc: use #27 skeleton streaming ONLY when unlensed and text search requested.
    if (
      options?.useSkeletons &&
      !effectiveLens &&
      query.kind === 'text' &&
      compiledText
    ) {
      const skeletonView = await openDocumentSkeleton(workspace, docId, {
        signal: options.signal,
      });

      if (isGrantChanged()) {
        skeletonView?.close();

        return;
      }

      if (skeletonView) {
        try {
          for await (const match of createSkeletonSearchCursor(
            skeletonView,
            compiledText,
            {
              batchSize: options.batchSize,
              limit: Math.min(limit - totalYielded, limitPerDoc - docYielded),
              signal: options.signal,
            }
          )) {
            yield {
              blockId: match.blockId,
              blockIndex: match.blockIndex,
              docId,
              kind: 'text',
              range: match.range,
              textMatch: {
                blockId: match.blockId,
                blockIndex: match.blockIndex,
                ...(match.groups !== undefined ? { groups: match.groups } : {}),
                ...(match.namedGroups !== undefined
                  ? { namedGroups: match.namedGroups }
                  : {}),
                range: match.range,
                text: match.text,
              },
            };
            docYielded += 1;
            totalYielded += 1;
            if (totalYielded >= limit || docYielded >= limitPerDoc) break;
          }
        } finally {
          skeletonView.close();
        }
        if (totalYielded >= limit) return;
        continue;
      }
    }

    const rawDoc = await workspace.readDocument(docId);

    if (isGrantChanged()) return;
    if (!rawDoc) continue;

    const projectedDoc = effectiveLens
      ? projectColdDocumentWithLens(host, docId, rawDoc, effectiveLens)
      : rawDoc;

    const roots = iterateDocumentValueRoots(projectedDoc);

    for (const rootEntry of roots) {
      assertNotAborted(options?.signal);
      if (query.kind === 'text' && compiledText) {
        for (const match of createSearchCursor(
          rootEntry.children,
          compiledText,
          {
            limit: Math.min(limit - totalYielded, limitPerDoc - docYielded),
            root: rootEntry.root,
            signal: options?.signal,
          }
        )) {
          yield {
            ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
            blockIndex: match.blockIndex,
            docId,
            kind: 'text',
            range: match.range,
            ...(match.root !== undefined ? { root: match.root } : {}),
            textMatch: match,
          };
          docYielded += 1;
          totalYielded += 1;
          if (totalYielded >= limit || docYielded >= limitPerDoc) break;
        }
      } else if (query.kind === 'pattern') {
        for (const match of matchNodes(rootEntry.children, query.pattern, {
          limit: Math.min(limit - totalYielded, limitPerDoc - docYielded),
          root: rootEntry.root,
          signal: options?.signal,
        })) {
          yield {
            ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
            blockIndex: match.blockIndex,
            docId,
            kind: 'pattern',
            patternMatch: match,
            range: match.range,
            ...(match.root !== undefined ? { root: match.root } : {}),
          };
          docYielded += 1;
          totalYielded += 1;
          if (totalYielded >= limit || docYielded >= limitPerDoc) break;
        }
      }
      if (totalYielded >= limit || docYielded >= limitPerDoc) break;
    }

    if (totalYielded >= limit) return;
  }
}

/**
 * Project cross-document `WorkspaceSearchHit`s into a live editable `#16` `MultiBuffer`.
 * Coalesces overlapping/adjacent context windows per `(docId, root)` into disjoint excerpts
 * backed by real persisted top-level block IDs (never synthetic skeleton IDs), and reports
 * any unresolvable hits in `skippedHits`.
 */
export const createWorkspaceSearchMultiBuffer = async <
  TSourceEditor extends EditorRuntimeCarrier = Editor,
  TCompositeEditor extends Editor = Editor,
>(
  workspace: Workspace<TSourceEditor>,
  hits: readonly WorkspaceSearchHit[],
  options?: WorkspaceSearchMultiBufferOptions<TSourceEditor, TCompositeEditor>
): Promise<WorkspaceSearchMultiBufferResult<TCompositeEditor>> => {
  const contextBefore = Math.max(0, options?.contextBefore ?? 0);
  const contextAfter = Math.max(0, options?.contextAfter ?? 0);
  const maxExcerpts = Math.max(1, options?.maxExcerpts ?? 256);
  const fallbackToFullDoc = Boolean(options?.fallbackToFullDoc);
  const host = getWorkspaceHost(workspace);
  const startGrantGen = host?.getGrantGeneration();
  const isGrantChanged = (): boolean =>
    startGrantGen !== undefined && host?.getGrantGeneration() !== startGrantGen;

  const byDocRoot = new Map<
    string,
    {
      docId: DocId;
      hits: WorkspaceSearchHit[];
      root: NamedRootKey | undefined;
    }
  >();

  for (const hit of hits) {
    const key = `${hit.docId}\u0000${hit.root ?? ''}`;
    let group = byDocRoot.get(key);

    if (!group) {
      group = { docId: hit.docId, hits: [], root: hit.root };
      byDocRoot.set(key, group);
    }
    group.hits.push(hit);
  }

  const excerpts: ExcerptInput[] = [];
  const skippedHits: WorkspaceSearchHit[] = [];

  for (const group of byDocRoot.values()) {
    if (excerpts.length >= maxExcerpts) {
      skippedHits.push(...group.hits);
      continue;
    }

    const handle = workspace.doc(group.docId);
    const effectiveLens = composeOptionalLenses(
      host?.getHandleLens(group.docId),
      options?.lens
    );
    let children: readonly Descendant[] | null = null;

    if (handle?.editor()) {
      const view = (options?.lens
        ? handle.view(options.lens)
        : handle.view()) as unknown as Editor;

      children = group.root ? view.read.root(group.root) : view.read.children();
    } else {
      const rawDoc = await workspace.readDocument(group.docId);

      if (isGrantChanged()) {
        skippedHits.push(...group.hits);
        continue;
      }

      if (rawDoc) {
        const projected = effectiveLens
          ? projectColdDocumentWithLens(
              host,
              group.docId,
              rawDoc,
              effectiveLens
            )
          : rawDoc;

        const projectedRoots = projected.roots as
          | Record<string, readonly Descendant[]>
          | undefined;

        children = group.root
          ? projectedRoots && Object.hasOwn(projectedRoots, group.root)
            ? projectedRoots[group.root]
            : null
          : projected.children;
      }
    }

    if (!children || children.length === 0) {
      skippedHits.push(...group.hits);
      continue;
    }

    const blockIndexById = new Map<string, number>();

    for (let i = 0; i < children.length; i += 1) {
      const block = children[i];

      if (ElementApi.isElement(block) && isPersistedBlockId(block.id)) {
        blockIndexById.set(block.id, i);
      }
    }

    const intervals: Array<{
      end: number;
      hits: WorkspaceSearchHit[];
      start: number;
    }> = [];
    let needsFullDocFallback = false;

    for (const hit of group.hits) {
      let resolvedIndex: number | undefined;

      if (hit.blockId !== undefined && isPersistedBlockId(hit.blockId)) {
        resolvedIndex = blockIndexById.get(hit.blockId);
        if (resolvedIndex === undefined) {
          skippedHits.push(hit);
          continue;
        }
      } else {
        const topBlock = children[hit.blockIndex];
        const persistedId =
          topBlock &&
          ElementApi.isElement(topBlock) &&
          isPersistedBlockId(topBlock.id)
            ? topBlock.id
            : null;

        if (!persistedId) {
          if (fallbackToFullDoc) {
            needsFullDocFallback = true;
          } else {
            skippedHits.push(hit);
          }
          continue;
        }
        resolvedIndex = hit.blockIndex;
      }

      const start = Math.max(0, resolvedIndex - contextBefore);
      const end = Math.min(children.length - 1, resolvedIndex + contextAfter);

      intervals.push({ end, hits: [hit], start });
    }

    if (needsFullDocFallback) {
      excerpts.push({
        ...(options?.authored ? { authored: options.authored } : {}),
        doc: group.docId,
        ...(options?.lens ? { lens: options.lens } : {}),
        range: { kind: 'full' },
        ...(group.root !== undefined ? { root: group.root } : {}),
      });
      continue;
    }

    intervals.sort((a, b) => a.start - b.start || a.end - b.end);

    const merged: Array<{
      end: number;
      hits: WorkspaceSearchHit[];
      start: number;
    }> = [];

    for (const interval of intervals) {
      const prev = merged.at(-1);

      if (prev && interval.start <= prev.end + 1) {
        prev.end = Math.max(prev.end, interval.end);
        prev.hits.push(...interval.hits);
      } else {
        merged.push({ ...interval });
      }
    }

    for (const window of merged) {
      if (excerpts.length >= maxExcerpts) {
        skippedHits.push(...window.hits);
        continue;
      }

      let startIdx = window.start;
      let endIdx = window.end;

      while (startIdx <= endIdx) {
        const b = children[startIdx];

        if (b && ElementApi.isElement(b) && isPersistedBlockId(b.id)) break;
        startIdx += 1;
      }
      while (endIdx >= startIdx) {
        const b = children[endIdx];

        if (b && ElementApi.isElement(b) && isPersistedBlockId(b.id)) break;
        endIdx -= 1;
      }

      if (startIdx > endIdx) {
        skippedHits.push(...window.hits);
        continue;
      }

      const startBlockId = (children[startIdx] as Element & { id: string }).id;
      const endBlockId = (children[endIdx] as Element & { id: string }).id;

      excerpts.push({
        ...(options?.authored ? { authored: options.authored } : {}),
        doc: group.docId,
        ...(options?.lens ? { lens: options.lens } : {}),
        range: {
          endBlockId,
          kind: 'blocks',
          startBlockId,
        },
        ...(group.root !== undefined ? { root: group.root } : {}),
      });
    }
  }

  const {
    authored: _authored,
    contextAfter: _ca,
    contextBefore: _cb,
    fallbackToFullDoc: _fb,
    lens: _lens,
    maxExcerpts: _me,
    ...mbOptions
  } = options ?? {};

  const multiBuffer = createMultiBuffer<TSourceEditor, TCompositeEditor>(
    workspace,
    {
      ...mbOptions,
      excerpts,
    }
  );

  return Object.freeze({
    excerptCount: excerpts.length,
    multiBuffer,
    skippedHits: Object.freeze(skippedHits),
  });
};
