import {
  type Anchor,
  type Descendant,
  type Editor,
  type EditorCommit,
  type EditorDocumentValue,
  ElementApi,
  type NamedRootKey,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  TextApi,
} from '../../core';
import {
  isRangeReplacedAsSlice,
  MAIN_ROOT_KEY,
  registerEditorTransactionGuard,
  resolveStoredAnchor,
  withStoredAuthoredRead,
} from '../../facade';
import {
  type AuthoredMoveInfo,
  buildCommentRootStream,
  buildCommentSliceStream,
  type CommentAnchor,
  type CommentAnchorSchema,
  type CommentRootStream,
  encodeCommentAnchorFromStream,
  isFillElementId,
  mayResolveCommentAnchorIn,
  readAuthoredMoveInfoInNodes,
} from '../../internal/comments/comment-anchor.internal';
import {
  beginTransition,
  type CommentStorageAdapter,
  type CommentTransitionContext,
  commitTransition,
  type StagedCommentTransition,
  stageTransitionEntry,
} from './comment-state-transition.internal';
import { rootKeyOf } from './comment-validation.internal';

const MAX_NEIGHBOR_SCAN = 4;

export type CommentCommitReconcilerHost = Readonly<{
  externalSync: Readonly<{ hasInFlightMutation: (id: string) => boolean }>;
  getRootStream: (
    root: NamedRootKey | undefined,
    cache?: Map<string, CommentRootStream | null>
  ) => CommentRootStream | null;
  rangesAwaitingMutate: ReadonlyMap<string, Anchor<Range>>;
  schemaOf: (view: Editor) => CommentAnchorSchema;
  storage: CommentStorageAdapter;
  storedRootChildren: (
    root: NamedRootKey | undefined
  ) => readonly Descendant[] | null;
  transitionCtx: CommentTransitionContext;
}>;

export const createCommentCommitReconciler = (
  host: CommentCommitReconcilerHost
) => {
  const {
    externalSync,
    getRootStream,
    rangesAwaitingMutate,
    schemaOf,
    storage,
    storedRootChildren,
    transitionCtx: ctx,
  } = host;
  const { editor, state } = ctx;
  const {
    anchors,
    lastEncodedAnchors,
    lastLiveRanges,
    orphans,
    threads,
    trackedAnchorIds,
    unresolvedAnchors,
  } = state;

  let stopCommitSubscription: (() => void) | null = null;
  let stopTransactionGuard: (() => void) | null = null;
  let pendingBeforeDocument: Readonly<{
    before: EditorDocumentValue;
    version: number;
  }> | null = null;

  const nodeHasVisibleContent = (node: Descendant): boolean => {
    if (TextApi.isText(node)) return node.text.trim().length > 0;
    if (!ElementApi.isElement(node)) return false;
    if (editor.read.schema.isVoid(node)) return true;
    for (const child of node.children) {
      if (nodeHasVisibleContent(child)) return true;
    }
    return false;
  };

  const expandNeighborBounds = (
    siblings: readonly Descendant[],
    minIdx: number,
    maxIdx: number
  ): readonly [number, number] => {
    let start = minIdx;
    for (
      let step = 1;
      step <= MAX_NEIGHBOR_SCAN && minIdx - step >= 0;
      step += 1
    ) {
      start = minIdx - step;
      const sibling = siblings[start];
      if (sibling && nodeHasVisibleContent(sibling)) break;
    }
    let end = maxIdx;
    for (
      let step = 1;
      step <= MAX_NEIGHBOR_SCAN && maxIdx + step < siblings.length;
      step += 1
    ) {
      end = maxIdx + step;
      const sibling = siblings[end];
      if (sibling && nodeHasVisibleContent(sibling)) break;
    }
    return [start, end];
  };

  const collectReplacedAndMovedIds = (
    commit: EditorCommit,
    beforeDocument: EditorDocumentValue | null,
    replacedSliceIds: Set<string>,
    movedAuthoredIds: Map<string, AuthoredMoveInfo>
  ) => {
    const insertedRootCache = new Map<string, boolean>();
    const hasInsertedNodesInRoot = (root: NamedRootKey | undefined) => {
      const key = rootKeyOf(root);
      const cached = insertedRootCache.get(key);
      if (cached !== undefined) return cached;
      const found = withStoredAuthoredRead(editor, () => {
        for (const nodeKey of commit.changed.nodeKeys('presence', root)) {
          if (editor.read.nodes.get(nodeKey)) return true;
        }
        return false;
      });
      insertedRootCache.set(key, found);
      return found;
    };

    for (const changedAnchor of commit.changed.anchors()) {
      const id = trackedAnchorIds.get(changedAnchor);
      const preRange = id === undefined ? null : lastLiveRanges.get(id);
      if (!id || !preRange || RangeApi.isCollapsed(preRange)) continue;
      const { root } = changedAnchor;
      const before =
        root === undefined
          ? { children: commit.before.children }
          : beforeDocument;
      if (
        before &&
        isRangeReplacedAsSlice(commit.changes, before, preRange, root)
      ) {
        replacedSliceIds.add(id);
        continue;
      }
      const isLiveThreadAnchor = anchors.get(id) === changedAnchor;
      const liveAnchor = isLiveThreadAnchor
        ? anchors.get(id)
        : orphans.get(id) === changedAnchor
          ? orphans.get(id)
          : undefined;
      if (!liveAnchor) continue;
      const mappedRange = withStoredAuthoredRead(editor, () =>
        resolveStoredAnchor(liveAnchor)
      );
      const collapsed =
        !mappedRange ||
        withStoredAuthoredRead(editor, () =>
          editor.read.ranges.isEmpty(mappedRange)
        );
      if (!collapsed) continue;
      let handledAsMove = false;
      if (before) {
        const beforeNodes =
          root === undefined
            ? before.children
            : before.roots && Object.hasOwn(before.roots, root)
              ? before.roots[root]
              : undefined;
        const moveInfo = beforeNodes
          ? readAuthoredMoveInfoInNodes(beforeNodes, preRange, schemaOf(editor))
          : null;
        if (moveInfo) {
          movedAuthoredIds.set(id, moveInfo);
          handledAsMove = true;
        }
      }
      if (
        !handledAsMove &&
        isLiveThreadAnchor &&
        hasInsertedNodesInRoot(root)
      ) {
        replacedSliceIds.add(id);
      }
    }
  };

  const onCommit = (commit: EditorCommit) => {
    const beforeDocument =
      pendingBeforeDocument?.version === commit.version
        ? pendingBeforeDocument.before
        : null;
    if (
      pendingBeforeDocument &&
      pendingBeforeDocument.version <= commit.version
    ) {
      pendingBeforeDocument = null;
    }
    if (state.destroyed) return;
    const isOwnRecordWrite = storage.consumeOwnRecordWrite?.(commit) ?? false;
    const isSnapshotCommit = commit.tags.includes('collaboration-snapshot');
    const isReplaceCommit = commit.changed.hasAny('replace');
    const hasRecordDeltas =
      storage.hasCommitDeltas?.(
        commit,
        isOwnRecordWrite,
        isSnapshotCommit,
        isReplaceCommit
      ) ?? false;

    if (
      !hasRecordDeltas &&
      unresolvedAnchors.size() === 0 &&
      anchors.size === 0 &&
      orphans.size === 0
    ) {
      return;
    }

    // Plite carries a `nearest` anchor onto the content of an atomic
    // replacement, even when the anchored text was only part of what was
    // replaced, so those threads re-resolve their quote like on a snapshot.
    // Whole-document replacements that insert new blocks and remove old
    // blocks also collapse live anchors onto boundaries and re-verify quotes.
    // Likewise, when a `#24` authored move settles (`decide('accept')` or
    // `decide('reject')`), the removed side collapses its anchor while the
    // paired twin survives.
    const replacedSliceIds = new Set<string>();
    const movedAuthoredIds = new Map<string, AuthoredMoveInfo>();
    if (!isSnapshotCommit && commit.changed.hasAny('document')) {
      collectReplacedAndMovedIds(
        commit,
        beforeDocument,
        replacedSliceIds,
        movedAuthoredIds
      );
    }

    let tx: StagedCommentTransition | null = null;
    const ensureTx = () => {
      tx ??= beginTransition(ctx);
      return tx;
    };

    let sharedStreamCache: Map<string, CommentRootStream | null> | null = null;
    const getSharedStreamCache = () => {
      sharedStreamCache ??= new Map<string, CommentRootStream | null>();
      return sharedStreamCache;
    };
    let cachedRevision: string | undefined;
    const readRevision = () => {
      cachedRevision ??= storage.storedRevision();
      return cachedRevision;
    };

    const snapshotDetachedIds = new Set<string>();
    const reverifiedLiveIds = new Set<string>();
    if (
      isSnapshotCommit ||
      replacedSliceIds.size > 0 ||
      movedAuthoredIds.size > 0 ||
      unresolvedAnchors.size() > 0
    ) {
      const isHydration = isReplaceCommit || isSnapshotCommit;
      const placedRoots = new Set<string>(commit.changed.rootPlacements());
      const streamCache = getSharedStreamCache();
      const beforeStreamCache = new Map<string, CommentRootStream | null>();
      const sliceStreamCache = new Map<string, CommentRootStream | null>();

      const getBeforeRootStream = (root: NamedRootKey | undefined) => {
        const key = rootKeyOf(root);
        const cached = beforeStreamCache.get(key);
        if (cached !== undefined) return cached;
        const nodes =
          root === undefined
            ? (beforeDocument?.children ?? commit.before.children)
            : beforeDocument?.roots && Object.hasOwn(beforeDocument.roots, root)
              ? beforeDocument.roots[root]
              : undefined;
        const built = nodes
          ? buildCommentRootStream(nodes, schemaOf(editor))
          : null;
        beforeStreamCache.set(key, built);
        return built;
      };
      const initialUnresolvedIds = new Set(unresolvedAnchors.keys());

      if (
        (isSnapshotCommit && (anchors.size > 0 || orphans.size > 0)) ||
        replacedSliceIds.size > 0 ||
        movedAuthoredIds.size > 0
      ) {
        const rootChangedPathsCache = new Map<
          string,
          Readonly<{ hasDeletedPresence: boolean; paths: readonly Path[] }>
        >();
        const readChangedPaths = (root: NamedRootKey | undefined) => {
          const key = rootKeyOf(root);
          const cached = rootChangedPathsCache.get(key);
          if (cached) return cached;
          const presenceKeys = new Set<NodeKey>(
            commit.changed.nodeKeys('presence', root)
          );
          const changedKeys = new Set<NodeKey>([
            ...commit.changed.nodeKeys('node', root),
            ...presenceKeys,
            ...commit.changed.nodeKeys('text', root),
          ]);
          const paths: Path[] = [];
          let hasDeletedPresence = false;
          withStoredAuthoredRead(editor, () => {
            for (const nodeKey of changedKeys) {
              const entry = editor.read.nodes.get(nodeKey);
              if (entry) {
                paths.push(entry[1]);
              } else if (presenceKeys.has(nodeKey)) {
                hasDeletedPresence = true;
              }
            }
          });
          const info = { hasDeletedPresence, paths };
          rootChangedPathsCache.set(key, info);
          return info;
        };
        const rangeTouchedBySnapshot = (
          range: Range,
          root: NamedRootKey | undefined
        ): boolean => {
          const { paths } = readChangedPaths(root);
          if (paths.length === 0) return false;
          const startPath = RangeApi.start(range).path;
          const endPath = RangeApi.end(range).path;
          for (const path of paths) {
            if (
              PathApi.isAncestor(path, startPath) ||
              PathApi.isAncestor(path, endPath) ||
              (PathApi.compare(startPath, path) <= 0 &&
                (PathApi.compare(path, endPath) <= 0 ||
                  PathApi.isAncestor(endPath, path)))
            ) {
              return true;
            }
          }
          return false;
        };

        const reverifyLiveMap = (
          map: Map<string, Anchor<Range>>,
          isOrphan: boolean
        ) => {
          for (const [id, live] of [...map.entries()]) {
            const moveInfo = movedAuthoredIds.get(id);
            if (
              externalSync.hasInFlightMutation(id) ||
              rangesAwaitingMutate.has(id) ||
              (!isSnapshotCommit && !replacedSliceIds.has(id) && !moveInfo)
            ) {
              continue;
            }
            const saved = lastEncodedAnchors.get(id);
            const { root } = live;
            const preRange = lastLiveRanges.get(id);
            const pre = preRange
              ? (() => {
                  const beforeStream = getBeforeRootStream(root);
                  return beforeStream
                    ? encodeCommentAnchorFromStream(beforeStream, preRange, {
                        root,
                      })
                    : null;
                })()
              : null;
            const primary = pre ?? saved;
            if (!primary) continue;
            const rootTouched =
              commit.changed.has('document', root) ||
              (root !== undefined && placedRoots.has(root)) ||
              (primary.root !== root &&
                (commit.changed.has('document', primary.root) ||
                  (primary.root !== undefined &&
                    placedRoots.has(primary.root))));
            if (!rootTouched) continue;

            const mappedRange = withStoredAuthoredRead(editor, () =>
              resolveStoredAnchor(live)
            );
            const mappedAttached = Boolean(
              mappedRange &&
              withStoredAuthoredRead(
                editor,
                () => !editor.read.ranges.isEmpty(mappedRange)
              )
            );
            const { hasDeletedPresence } = readChangedPaths(root);
            const touchedByLivePaths =
              mappedAttached && mappedRange
                ? rangeTouchedBySnapshot(mappedRange, root)
                : true;
            if (
              !replacedSliceIds.has(id) &&
              !moveInfo &&
              mappedAttached &&
              mappedRange &&
              !touchedByLivePaths &&
              !hasDeletedPresence
            ) {
              continue;
            }

            const currentRevision = readRevision();

            // When a snapshot deletes an intervening block inside a multi-block
            // comment whose own start and end blocks survived intact, keep the
            // live span attached and refresh its saved quote instead of
            // detaching against the stale pre-deletion quote.
            if (
              mappedAttached &&
              mappedRange &&
              hasDeletedPresence &&
              primary.start.elementId !== primary.end.elementId
            ) {
              const beforeStream = getBeforeRootStream(root);
              const postStream = getRootStream(root, streamCache);
              const postEncoded = postStream
                ? encodeCommentAnchorFromStream(postStream, mappedRange, {
                    revision: currentRevision,
                    root,
                  })
                : null;
              const beforeStart = beforeStream?.blocksById.get(
                primary.start.elementId
              );
              const postStart = postEncoded
                ? postStream?.blocksById.get(postEncoded.start.elementId)
                : undefined;
              const beforeEnd = beforeStream?.blocksById.get(
                primary.end.elementId
              );
              const postEnd = postEncoded
                ? postStream?.blocksById.get(postEncoded.end.elementId)
                : undefined;
              const beforeStartBlock =
                beforeStart?.length === 1 ? beforeStart[0] : undefined;
              const postStartBlock =
                postStart?.length === 1 ? postStart[0] : undefined;
              const beforeEndBlock =
                beforeEnd?.length === 1 ? beforeEnd[0] : undefined;
              const postEndBlock =
                postEnd?.length === 1 ? postEnd[0] : undefined;
              if (
                beforeStream &&
                postStream &&
                postEncoded &&
                beforeStartBlock &&
                postStartBlock &&
                beforeEndBlock &&
                postEndBlock &&
                postEncoded.start.elementId === primary.start.elementId &&
                postEncoded.end.elementId === primary.end.elementId &&
                beforeStartBlock.text.slice(primary.start.offset) ===
                  postStartBlock.text.slice(postEncoded.start.offset) &&
                beforeEndBlock.text.slice(0, primary.end.offset) ===
                  postEndBlock.text.slice(0, postEncoded.end.offset)
              ) {
                const beforeStartIdx =
                  beforeStream.blocks.indexOf(beforeStartBlock);
                const beforeEndIdx =
                  beforeStream.blocks.indexOf(beforeEndBlock);
                const postStartIdx = postStream.blocks.indexOf(postStartBlock);
                const postEndIdx = postStream.blocks.indexOf(postEndBlock);
                const beforeInterior =
                  beforeStartIdx !== -1 && beforeEndIdx > beforeStartIdx
                    ? beforeStream.blocks.slice(
                        beforeStartIdx + 1,
                        beforeEndIdx
                      )
                    : null;
                const postInterior =
                  postStartIdx !== -1 && postEndIdx > postStartIdx
                    ? postStream.blocks.slice(postStartIdx + 1, postEndIdx)
                    : null;
                let interiorPreserved =
                  beforeInterior !== null &&
                  postInterior !== null &&
                  postInterior.length < beforeInterior.length;
                if (interiorPreserved && beforeInterior && postInterior) {
                  let cursor = 0;
                  for (const block of postInterior) {
                    let matched = false;
                    while (cursor < beforeInterior.length) {
                      const prev = beforeInterior[cursor];
                      cursor += 1;
                      if (
                        prev.elementId !== null &&
                        prev.elementId === block.elementId &&
                        prev.text === block.text
                      ) {
                        matched = true;
                        break;
                      }
                    }
                    if (!matched) {
                      interiorPreserved = false;
                      break;
                    }
                  }
                }
                if (interiorPreserved) {
                  lastLiveRanges.set(id, mappedRange);
                  stageTransitionEntry(ctx, ensureTx(), {
                    anchorTouched: true,
                    encodedAnchor: postEncoded,
                    id,
                    kind: 'anchor',
                  });
                  if (!isOrphan) {
                    reverifiedLiveIds.add(id);
                  }
                  continue;
                }
              }
            }

            const restrictToElementId =
              moveInfo && primary.start.elementId === primary.end.elementId
                ? moveInfo.kind === 'insert'
                  ? (moveInfo.asElementId ?? undefined)
                  : isFillElementId(primary.start.elementId)
                    ? undefined
                    : primary.start.elementId
                : undefined;

            const resolveCandidate = (
              candidate: CommentAnchor,
              allowFuzzy: boolean,
              allowTier3 = true
            ) =>
              ctx.resolveAnchorPayload(candidate, {
                allowFuzzy,
                allowTier3,
                currentRevision,
                restrictToElementId: allowTier3
                  ? undefined
                  : restrictToElementId,
                streamCache,
              });
            const matched =
              (restrictToElementId
                ? (resolveCandidate(primary, true, false) ??
                  (saved && saved !== primary
                    ? resolveCandidate(saved, true, false)
                    : null))
                : null) ??
              resolveCandidate(primary, false) ??
              (saved && saved !== primary
                ? resolveCandidate(saved, false)
                : null) ??
              resolveCandidate(primary, true) ??
              (saved && saved !== primary
                ? resolveCandidate(saved, true)
                : null);

            if (matched) {
              const { encoded, range: matchedRange } = matched;
              if (
                mappedAttached &&
                mappedRange &&
                RangeApi.equals(mappedRange, matchedRange)
              ) {
                lastEncodedAnchors.set(id, encoded);
                lastLiveRanges.set(id, matchedRange);
                if (!isOrphan) {
                  reverifiedLiveIds.add(id);
                }
                continue;
              }
              const nextLive = ctx.anchorAt(matchedRange);
              stageTransitionEntry(ctx, ensureTx(), {
                ...(isOrphan ? { orphan: nextLive } : { anchor: nextLive }),
                encodedAnchor: encoded,
                id,
                kind: 'anchor',
              });
              if (!isOrphan) {
                reverifiedLiveIds.add(id);
              }
              continue;
            }

            stageTransitionEntry(ctx, ensureTx(), {
              ...(isOrphan ? { orphan: null } : { anchor: null }),
              id,
              kind: 'anchor',
              unresolvedAnchor: primary,
            });
            snapshotDetachedIds.add(id);
          }
        };

        reverifyLiveMap(anchors, false);
        reverifyLiveMap(orphans, true);
      }

      if (initialUnresolvedIds.size > 0) {
        const touchedRootKeys = new Set<string>();
        if (isHydration) {
          unresolvedAnchors.forEachRoot((_ids, rootKey) =>
            touchedRootKeys.add(rootKey)
          );
        } else {
          unresolvedAnchors.forEachRoot((_ids, rootKey) => {
            const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
            if (
              commit.changed.has('document', root) ||
              (root !== undefined && placedRoots.has(root))
            ) {
              touchedRootKeys.add(rootKey);
            }
          });
        }

        const candidates = new Set<string>();
        const replacedRoots = new Set<string>();
        if (touchedRootKeys.size > 0) {
          if (isHydration) {
            touchedRootKeys.forEach((rootKey) => {
              unresolvedAnchors.forRoot(rootKey)?.forEach((id) => {
                if (initialUnresolvedIds.has(id)) candidates.add(id);
              });
            });
          } else {
            // Drive ordinary retries from changed elements, their context neighbors, and surviving unresolved elements after deletions.
            withStoredAuthoredRead(editor, () => {
              const collectElementIds = (
                node: Descendant,
                byElement: ReadonlyMap<string, ReadonlySet<string>>,
                recurse: boolean
              ) => {
                if (!ElementApi.isElement(node)) return;
                const elementId = (node as { id?: unknown }).id;
                if (typeof elementId === 'string') {
                  byElement.get(elementId)?.forEach((id) => {
                    if (initialUnresolvedIds.has(id)) candidates.add(id);
                  });
                }
                if (!recurse) return;
                for (const child of node.children) {
                  if (ElementApi.isElement(child)) {
                    collectElementIds(child, byElement, true);
                  }
                }
              };

              touchedRootKeys.forEach((rootKey) => {
                const byElement = unresolvedAnchors.forRootElement(rootKey);
                const contextByElement =
                  unresolvedAnchors.forRootElementWithContext(rootKey);
                const multiIds = unresolvedAnchors.multiBlockForRoot(rootKey);
                if (
                  (!byElement || byElement.size === 0) &&
                  (!multiIds || multiIds.size === 0)
                ) {
                  return;
                }

                const root = rootKey === MAIN_ROOT_KEY ? undefined : rootKey;
                const presenceKeys = new Set<NodeKey>(
                  commit.changed.nodeKeys('presence', root)
                );
                const changedKeys = new Set<NodeKey>([
                  ...commit.changed.nodeKeys('node', root),
                  ...presenceKeys,
                  ...commit.changed.nodeKeys('text', root),
                ]);
                const hasStructure = commit.changed.has('structure', root);

                if (
                  changedKeys.size === 0 &&
                  root !== undefined &&
                  placedRoots.has(root)
                ) {
                  const placedChildren = storedRootChildren(root);
                  if (placedChildren && byElement) {
                    for (const child of placedChildren) {
                      collectElementIds(child, byElement, true);
                    }
                  }
                  return;
                }

                const children = storedRootChildren(root);
                if (!children) return;

                const visitedBlocks = new Set<number>();
                const changedTopBlocks = new Set<number>();
                const changedPaths: Path[] = [];
                let hasDeletedPresence = false;
                let hasInsertedPresence = false;
                for (const key of changedKeys) {
                  const entry = editor.read.nodes.get(key);
                  if (!entry) {
                    if (presenceKeys.has(key)) hasDeletedPresence = true;
                    continue;
                  }
                  if (presenceKeys.has(key)) hasInsertedPresence = true;
                  const [node, path] = entry;
                  if (multiIds && multiIds.size > 0) changedPaths.push(path);
                  if (byElement) {
                    if (path.length > 0) changedTopBlocks.add(path[0]);
                    if (ElementApi.isElement(node)) {
                      collectElementIds(node, byElement, hasStructure);
                    }
                    // Walk ancestor elements of a changed text/inline node to reach its leaf block ID.
                    for (let depth = path.length - 1; depth >= 1; depth -= 1) {
                      const ancestor = NodeApi.getIf(
                        { children, type: '' },
                        path.slice(0, depth)
                      );
                      if (ElementApi.isElement(ancestor)) {
                        collectElementIds(ancestor, byElement, false);
                      }
                    }
                  }
                }

                if (hasDeletedPresence && hasInsertedPresence) {
                  replacedRoots.add(rootKey);
                  unresolvedAnchors.forRoot(rootKey)?.forEach((id) => {
                    if (initialUnresolvedIds.has(id)) candidates.add(id);
                  });
                }

                if (contextByElement && contextByElement.size > 0) {
                  changedTopBlocks.forEach((blockIndex) => {
                    const [startIdx, endIdx] = expandNeighborBounds(
                      children,
                      blockIndex,
                      blockIndex
                    );
                    for (let idx = startIdx; idx <= endIdx; idx += 1) {
                      if (visitedBlocks.has(idx)) continue;
                      visitedBlocks.add(idx);
                      const top = children[idx];
                      if (top) collectElementIds(top, contextByElement, true);
                    }
                  });

                  if (hasDeletedPresence) {
                    contextByElement.forEach((ids, elementId) => {
                      let needsCheck = false;
                      ids.forEach((id) => {
                        if (
                          initialUnresolvedIds.has(id) &&
                          !candidates.has(id)
                        ) {
                          needsCheck = true;
                        }
                      });
                      if (!needsCheck) return;
                      const found = editor.read.nodes.byId(elementId);
                      if (!found || rootKeyOf(found.root) !== rootKey) return;
                      ids.forEach((id) => {
                        if (initialUnresolvedIds.has(id)) candidates.add(id);
                      });
                    });
                  }
                }

                if (
                  multiIds &&
                  multiIds.size > 0 &&
                  (changedPaths.length > 0 || hasDeletedPresence)
                ) {
                  multiIds.forEach((id) => {
                    if (!initialUnresolvedIds.has(id) || candidates.has(id)) {
                      return;
                    }
                    const raw = unresolvedAnchors.get(id);
                    if (!raw) return;
                    const startEntry = editor.read.nodes.byId(
                      raw.start.elementId
                    );
                    const endEntry = editor.read.nodes.byId(raw.end.elementId);
                    if (
                      !startEntry ||
                      !endEntry ||
                      rootKeyOf(startEntry.root) !== rootKey ||
                      rootKeyOf(endEntry.root) !== rootKey
                    ) {
                      return;
                    }
                    if (hasDeletedPresence) {
                      candidates.add(id);
                      return;
                    }
                    const [lowPath, highPath] =
                      PathApi.compare(startEntry.path, endEntry.path) <= 0
                        ? [startEntry.path, endEntry.path]
                        : [endEntry.path, startEntry.path];
                    for (const changedPath of changedPaths) {
                      if (
                        PathApi.compare(lowPath, changedPath) <= 0 &&
                        (PathApi.compare(changedPath, highPath) <= 0 ||
                          PathApi.isAncestor(highPath, changedPath))
                      ) {
                        candidates.add(id);
                        break;
                      }
                    }
                  });
                }
              });
            });
          }
        }

        if (candidates.size > 0) {
          const getCandidateStream = (
            raw: CommentAnchor
          ): CommentRootStream | null => {
            if (isHydration || replacedRoots.has(rootKeyOf(raw.root))) {
              return getRootStream(raw.root, streamCache);
            }
            return withStoredAuthoredRead(editor, () => {
              const targetRootKey = rootKeyOf(raw.root);
              const startEntry = editor.read.nodes.byId(raw.start.elementId);
              const endEntry =
                raw.end.elementId === raw.start.elementId
                  ? startEntry
                  : editor.read.nodes.byId(raw.end.elementId);
              const validStart =
                startEntry && rootKeyOf(startEntry.root) === targetRootKey
                  ? startEntry
                  : undefined;
              const validEnd =
                endEntry && rootKeyOf(endEntry.root) === targetRootKey
                  ? endEntry
                  : undefined;

              if (!validStart && !validEnd) return null;

              const children = storedRootChildren(raw.root);
              if (!children || children.length === 0) return null;

              const buildCachedSliceStream = (
                parentPath: Path,
                siblings: readonly Descendant[],
                minIdx: number,
                maxIdx: number
              ) => {
                const cacheKey = `${targetRootKey}|${parentPath.join(',')}|${minIdx}:${maxIdx}`;
                if (sliceStreamCache.has(cacheKey)) {
                  return sliceStreamCache.get(cacheKey) ?? null;
                }
                const sliceEntries: Array<
                  Readonly<{ node: Descendant; path: Path }>
                > = [];
                for (let index = minIdx; index <= maxIdx; index += 1) {
                  const node = siblings[index];
                  if (node) {
                    sliceEntries.push({
                      node,
                      path: [...parentPath, index],
                    });
                  }
                }
                const built = buildCommentSliceStream(
                  sliceEntries,
                  schemaOf(editor)
                );
                sliceStreamCache.set(cacheKey, built);
                return built;
              };

              const maxBlockSpan =
                raw.start.elementId === raw.end.elementId
                  ? 0
                  : Math.max(2, raw.quote.exact.split('\n').length + 1);

              // Prefer slicing inside the shared parent container so anchors inside
              // large containers (tables/blockquotes) serialize only nearby leaf blocks.
              const firstEntry = validStart ?? validEnd;
              const secondEntry = validEnd ?? validStart;
              if (!firstEntry || !secondEntry) return null;

              const firstParent = firstEntry.path.slice(0, -1);
              const secondParent = secondEntry.path.slice(0, -1);
              const sameParent = PathApi.equals(firstParent, secondParent);

              if (sameParent) {
                let siblings: readonly Descendant[] | undefined;
                if (firstParent.length === 0) {
                  siblings = children;
                } else {
                  const parentNode = NodeApi.getIf(
                    { children, type: '' },
                    firstParent
                  );
                  if (ElementApi.isElement(parentNode)) {
                    siblings = parentNode.children;
                  }
                }
                const aIdx = firstEntry.path.at(-1);
                const bIdx = secondEntry.path.at(-1);

                if (
                  siblings &&
                  aIdx !== undefined &&
                  bIdx !== undefined &&
                  Math.abs(bIdx - aIdx) <= maxBlockSpan
                ) {
                  const [minIdx, maxIdx] = expandNeighborBounds(
                    siblings,
                    Math.min(aIdx, bIdx),
                    Math.max(aIdx, bIdx)
                  );
                  // When a nested container slice reaches its start or end boundary,
                  // fall through to the top-level neighbor slice so cross-container
                  // quote prefix/suffix context is preserved.
                  if (
                    firstParent.length === 0 ||
                    (minIdx > 0 && maxIdx < siblings.length - 1)
                  ) {
                    return buildCachedSliceStream(
                      firstParent,
                      siblings,
                      minIdx,
                      maxIdx
                    );
                  }
                } else if (firstParent.length === 0) {
                  return null;
                }
              }

              const startTop = firstEntry.path[0];
              const endTop = secondEntry.path[0];
              if (
                startTop === undefined ||
                endTop === undefined ||
                Math.abs(endTop - startTop) > maxBlockSpan
              ) {
                return null;
              }
              const [minTop, maxTop] = expandNeighborBounds(
                children,
                Math.min(startTop, endTop),
                Math.max(startTop, endTop)
              );
              return buildCachedSliceStream([], children, minTop, maxTop);
            });
          };

          candidates.forEach((id) => {
            const raw = unresolvedAnchors.get(id);
            if (!raw) return;
            const existingLive = anchors.get(id);
            if (ctx.hasAttachedLiveAnchor(existingLive)) {
              stageTransitionEntry(ctx, ensureTx(), {
                id,
                kind: 'anchor',
                unresolvedAnchor: null,
              });
              return;
            }
            if (!isHydration) {
              const block = withStoredAuthoredRead(
                editor,
                () => editor.read.nodes.byId(raw.start.elementId)?.node
              );
              if (block && !mayResolveCommentAnchorIn(block, raw)) return;
            }
            const stream = getCandidateStream(raw);
            if (!stream) return;
            const isReplacedRoot = replacedRoots.has(rootKeyOf(raw.root));
            const needsRevision =
              isHydration ||
              isReplacedRoot ||
              isFillElementId(raw.start.elementId) ||
              isFillElementId(raw.end.elementId);
            const currentRevision = needsRevision ? readRevision() : undefined;
            const resolved = ctx.resolveAnchorPayload(raw, {
              allowTier3: (isHydration || isReplacedRoot) && !existingLive,
              currentRevision,
              stream,
            });
            if (!resolved) return;
            const thread = threads.get(id);
            if (thread && thread.target.type !== 'range') {
              stageTransitionEntry(ctx, ensureTx(), {
                id,
                kind: 'anchor',
                unresolvedAnchor: null,
              });
              return;
            }
            const live = ctx.anchorAt(resolved.range);
            const nextEncoded =
              currentRevision === undefined
                ? (encodeCommentAnchorFromStream(stream, resolved.range, {
                    revision: readRevision(),
                    root: raw.root,
                  }) ?? resolved.encoded)
                : resolved.encoded;
            stageTransitionEntry(ctx, ensureTx(), {
              ...(thread ? { anchor: live } : { orphan: live }),
              encodedAnchor: nextEncoded,
              id,
              kind: 'anchor',
              unresolvedAnchor: null,
            });
          });
        }
      }
    }

    if (hasRecordDeltas) {
      storage.reconcileCommit?.(commit, {
        ensureTx,
        isReplaceCommit,
        isSnapshotCommit,
        readRevision,
        snapshotDetachedIds,
        streamCache: getSharedStreamCache(),
      });
    }

    const changedLiveAnchorIds = new Set<string>();
    if (anchors.size > 0 || orphans.size > 0) {
      for (const changedAnchor of commit.changed.anchors()) {
        const id = trackedAnchorIds.get(changedAnchor);
        if (!id) continue;
        const anchor =
          anchors.get(id) === changedAnchor
            ? anchors.get(id)
            : orphans.get(id) === changedAnchor
              ? orphans.get(id)
              : undefined;
        if (!anchor) continue;
        const nextRange = withStoredAuthoredRead(editor, () =>
          resolveStoredAnchor(anchor)
        );
        if (nextRange) {
          lastLiveRanges.set(id, nextRange);
          if (anchors.get(id) === anchor) {
            changedLiveAnchorIds.add(id);
          }
          if (
            anchors.get(id) === anchor &&
            unresolvedAnchors.has(id) &&
            withStoredAuthoredRead(
              editor,
              () => !editor.read.ranges.isEmpty(nextRange)
            )
          ) {
            stageTransitionEntry(ctx, ensureTx(), {
              id,
              kind: 'anchor',
              unresolvedAnchor: null,
            });
          }
        } else {
          lastLiveRanges.delete(id);
        }
      }
    }

    if (tx) {
      commitTransition(ctx, tx);
    }

    storage.refreshAnchorsAfterLocalEdit?.(commit, {
      changedLiveAnchorIds,
      isOwnRecordWrite,
      isReplaceCommit,
      isSnapshotCommit,
      reverifiedLiveIds,
    });
  };

  const ensureSubscribed = () => {
    if (state.destroyed || stopCommitSubscription) {
      return;
    }
    stopTransactionGuard = registerEditorTransactionGuard(
      editor,
      ({ before, commit }) => {
        if (state.destroyed) {
          return undefined;
        }
        const onOwnRecordCommitted = storage.observeOwnRecordGuard?.(commit);
        let captureBefore = false;
        if (anchors.size > 0 || orphans.size > 0) {
          const isSnapshot = commit.tags.includes('collaboration-snapshot');
          let needsNamedRootBefore = false;
          if (!isSnapshot && commit.changed.hasAny('document')) {
            for (const anchor of anchors.values()) {
              if (
                anchor.root !== undefined &&
                commit.changed.has('document', anchor.root)
              ) {
                needsNamedRootBefore = true;
                break;
              }
            }
            if (!needsNamedRootBefore) {
              for (const anchor of orphans.values()) {
                if (
                  anchor.root !== undefined &&
                  commit.changed.has('document', anchor.root)
                ) {
                  needsNamedRootBefore = true;
                  break;
                }
              }
            }
          }
          captureBefore = isSnapshot || needsNamedRootBefore;
        }
        if (!onOwnRecordCommitted && !captureBefore) {
          return undefined;
        }
        return () => {
          onOwnRecordCommitted?.();
          if (captureBefore) {
            pendingBeforeDocument = { before, version: commit.version };
          }
        };
      }
    );
    stopCommitSubscription = editor.subscribeCommit(onCommit);
  };

  const destroy = () => {
    if (stopCommitSubscription) {
      stopCommitSubscription();
      stopCommitSubscription = null;
    }
    if (stopTransactionGuard) {
      stopTransactionGuard();
      stopTransactionGuard = null;
    }
    pendingBeforeDocument = null;
  };

  return {
    destroy,
    ensureSubscribed,
  };
};
