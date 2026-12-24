import {
  type Commit,
  type Descendant,
  getPlainText,
  isElementNode,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  sameValue,
} from '../../core';
import { countWork } from '../../core/ports';
import { mapPoint } from '../../core/steps';
import {
  encodeCommentAnchorFromStream,
  resolveCommentAnchor,
} from '../../interchange/comment-anchor.internal';
import {
  commentRevision,
  extractInsertedSpanInBlock,
  isAnchorCollapsed,
  recoverCommentQuote,
  storedStream,
  streamForNodes,
} from './anchors';
import {
  findBlockIndexByElementId,
  getBlockOffsetForPoint,
  getElementIdForBlock,
  resolvePointFromBlockOffset,
  toDocRoot,
} from './outcomes';
import {
  type CommentsApiContext,
  getSessionState,
  reanchorStoredAnchor,
} from './state';
import type { CommentAnchor, SessionCommentsState } from './types';

function getRootChildrenFromDoc(
  doc: Commit['before'],
  root: string | undefined
): readonly Descendant[] {
  if (!root) return doc.children;
  return doc.roots && Object.hasOwn(doc.roots, root)
    ? (doc.roots[root] ?? [])
    : [];
}

type SpliceTextStep = Extract<Commit['steps'][number], { kind: 'spliceText' }>;

function comparePoints(a: Point, b: Point): number {
  const pc = pathCompare(a.path, b.path);
  return pc !== 0 ? pc : a.offset - b.offset;
}

function isReplaceAllCommit(
  commit: Commit,
  hasStructuralStep: boolean
): boolean {
  if (
    !hasStructuralStep ||
    !commit.before.children.length ||
    !commit.steps.some(
      (step) =>
        step.kind === 'spliceChildren' &&
        !step.path.length &&
        !step.root &&
        step.insert.length
    )
  ) {
    return false;
  }
  const remaining = new Set(commit.after.children);
  return commit.before.children.every((node) => !remaining.has(node));
}

function remapAnchorsAfterReplace(
  ctx: CommentsApiContext,
  st: SessionCommentsState,
  skipIds?: ReadonlyMap<string, CommentAnchor>
): boolean {
  let anyChanged = false;
  for (const [id, anchor] of st.localAnchors) {
    if (skipIds?.has(id)) continue;
    const stream = storedStream(ctx.rootEd, anchor.root);
    const next =
      recoverCommentQuote(stream, anchor) ?? reanchorStoredAnchor(ctx, anchor);
    if (!sameValue(next, anchor)) {
      st.localAnchors.set(id, next);
      anyChanged = true;
    }
  }
  return anyChanged;
}

function mapSamePathSpliceText(
  startPt: Point,
  endPt: Point,
  step: SpliceTextStep,
  anchor: CommentAnchor,
  wasCollapsed: boolean,
  isHistoric: boolean,
  collapsedInCommit: boolean
): {
  collapsedInCommit: boolean;
  endPt: Point;
  startPt: Point;
} {
  const delLen = step.removed.length;
  const insLen = step.insert.length;
  let s = startPt.offset;
  let e = endPt.offset;
  let nextCollapsed = collapsedInCommit;

  if (wasCollapsed && s === e) {
    if (isHistoric && insLen > 0 && step.offset === s) {
      const { exact } = anchor.quote;
      if (exact && step.insert === exact) {
        e = s + insLen;
      } else if (exact) {
        const matchIdx = step.insert.indexOf(exact);
        if (matchIdx !== -1) {
          s += matchIdx;
          e = s + exact.length;
        } else {
          e = s + insLen;
        }
      } else {
        e = s + insLen;
      }
    } else {
      if (delLen > 0) {
        if (s > step.offset + delLen) s -= delLen;
        else if (s > step.offset) s = step.offset;
      }
      if (insLen > 0 && step.offset <= s) {
        s += insLen;
      }
      e = s;
    }
  } else {
    if (delLen > 0) {
      if (step.offset <= s && step.offset + delLen >= e) {
        s = step.offset;
        e = step.offset;
        nextCollapsed = true;
      } else {
        if (s > step.offset + delLen) s -= delLen;
        else if (s > step.offset) s = step.offset;
        if (e > step.offset + delLen) e -= delLen;
        else if (e > step.offset) e = step.offset;
      }
    }
    if (insLen > 0) {
      if (nextCollapsed && step.offset === s) {
        const { exact } = anchor.quote;
        const matchIdx = isHistoric && exact ? step.insert.indexOf(exact) : -1;
        if (matchIdx !== -1) {
          s += matchIdx;
          e = s + exact.length;
        } else {
          e = s + insLen;
        }
        nextCollapsed = false;
      } else if (step.offset <= s) {
        s += insLen;
        e += insLen;
      } else if (step.offset < e) {
        e += insLen;
      }
    }
  }

  return {
    collapsedInCommit: nextCollapsed,
    endPt: {
      offset: e,
      path: endPt.path,
      ...(endPt.root ? { root: endPt.root } : {}),
    },
    startPt: {
      offset: s,
      path: startPt.path,
      ...(startPt.root ? { root: startPt.root } : {}),
    },
  };
}

function stepAnchorPointsThroughCommit(
  initialStart: Point,
  initialEnd: Point,
  commit: Commit,
  root: string | undefined,
  anchor: CommentAnchor,
  isHistoric: boolean
): {
  collapsedInCommit: boolean;
  endPt: Point | null;
  removedByDeletion: boolean;
  startPt: Point | null;
  wasCollapsed: boolean;
} {
  let startPt: Point | null = initialStart;
  let endPt: Point | null = initialEnd;
  const wasCollapsed = comparePoints(initialStart, initialEnd) === 0;
  let collapsedInCommit = false;
  let removedByDeletion = false;

  for (const step of commit.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'setMeta' ||
      step.kind === 'recordOp' ||
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks'
    ) {
      continue;
    }
    if (
      startPt &&
      endPt &&
      step.kind === 'spliceText' &&
      step.root === root &&
      pathEquals(startPt.path, step.path) &&
      pathEquals(endPt.path, step.path)
    ) {
      ({ collapsedInCommit, endPt, startPt } = mapSamePathSpliceText(
        startPt,
        endPt,
        step,
        anchor,
        wasCollapsed,
        isHistoric,
        collapsedInCommit
      ));
      continue;
    }

    const nextStart: Point | null =
      startPt === null
        ? null
        : step.kind === 'splitNode' &&
            !wasCollapsed &&
            step.root === root &&
            pathEquals(startPt.path, step.path) &&
            startPt.offset === step.position
          ? {
              offset: 0,
              path: [
                ...startPt.path.slice(0, -1),
                (startPt.path.at(-1) ?? 0) + 1,
              ],
            }
          : mapPoint(startPt, step, root, 1);
    const nextEnd: Point | null =
      endPt === null ? null : mapPoint(endPt, step, root, -1);

    if (nextStart && nextEnd) {
      const prevCollapsed =
        startPt !== null &&
        endPt !== null &&
        comparePoints(startPt, endPt) === 0;
      startPt = nextStart;
      endPt = nextEnd;
      if (comparePoints(startPt, endPt) > 0) {
        startPt = endPt;
      }
      if (!prevCollapsed && comparePoints(startPt, endPt) === 0) {
        collapsedInCommit = true;
      }
    } else if (!nextStart && nextEnd && step.kind === 'spliceChildren') {
      const parentPath = step.path;
      const fallbackIdx = Math.min(
        step.index,
        nextEnd.path[parentPath.length] ?? step.index
      );
      startPt = {
        offset: 0,
        path:
          parentPath.length === 0
            ? [fallbackIdx, 0]
            : [...parentPath, fallbackIdx],
      };
      endPt = nextEnd;
      if (comparePoints(startPt, endPt) > 0) {
        startPt = endPt;
      }
      if (comparePoints(startPt, endPt) === 0) {
        collapsedInCommit = true;
      }
    } else if (nextStart && !nextEnd && step.kind === 'spliceChildren') {
      startPt = nextStart;
      endPt = nextStart;
      collapsedInCommit = true;
    } else {
      if (
        (!nextStart || !nextEnd) &&
        ((step.kind === 'spliceChildren' &&
          step.removed.length > 0 &&
          step.insert.length === 0) ||
          (step.kind === 'spliceText' &&
            step.removed.length > 0 &&
            step.insert.length === 0) ||
          step.kind === 'joinNodes')
      ) {
        removedByDeletion = true;
      }
      startPt = nextStart;
      endPt = nextEnd;
      break;
    }
  }

  return { collapsedInCommit, endPt, removedByDeletion, startPt, wasCollapsed };
}

function mapAnchorsForStructuralCommit(
  ctx: CommentsApiContext,
  st: SessionCommentsState,
  commit: Commit,
  isHistoric: boolean,
  skipIds?: ReadonlyMap<string, CommentAnchor>
): boolean {
  let anyChanged = false;

  for (const [id, anchor] of st.localAnchors) {
    if (skipIds?.has(id)) continue;
    const root = toDocRoot(anchor.root);
    if (
      !commit.steps.some(
        (step) =>
          (step.kind !== 'moveNode' &&
            toDocRoot('root' in step ? step.root : undefined) === root) ||
          step.kind === 'moveNode'
      )
    ) {
      continue;
    }
    const beforeNodes = getRootChildrenFromDoc(commit.before, root);
    const afterNodes = getRootChildrenFromDoc(commit.after, root);
    const startIdx = findBlockIndexByElementId(
      beforeNodes,
      anchor.start.elementId
    );
    const endIdx = findBlockIndexByElementId(beforeNodes, anchor.end.elementId);
    if (startIdx === -1 || endIdx === -1) {
      const waiting = getSessionState(ctx).unresolved.has(anchor);
      const reanchored = reanchorStoredAnchor(ctx, anchor, !waiting);
      if (waiting && !getSessionState(ctx).unresolved.has(anchor)) {
        anyChanged = true;
      }
      if (reanchored !== anchor) {
        st.localAnchors.set(id, reanchored);
        anyChanged = true;
      }
      continue;
    }

    const source = beforeNodes[startIdx];
    if (
      startIdx === endIdx &&
      Array.isArray(source.authored) &&
      source.authored.some((mark) => mark.kind === 'delete' && mark.move) &&
      findBlockIndexByElementId(afterNodes, anchor.start.elementId) !== -1
    ) {
      const moved = recoverCommentQuote(storedStream(ctx.rootEd, root), anchor);
      if (moved && moved.start.elementId === anchor.start.elementId) {
        st.localAnchors.set(id, moved);
        anyChanged = true;
        continue;
      }
    }

    const initialStart = resolvePointFromBlockOffset(
      beforeNodes[startIdx],
      startIdx,
      anchor.start.offset,
      root,
      anchor.start.offset < anchor.end.offset
    );
    const initialEnd = resolvePointFromBlockOffset(
      beforeNodes[endIdx],
      endIdx,
      anchor.end.offset,
      root
    );
    if (!initialStart || !initialEnd) continue;

    const {
      collapsedInCommit,
      endPt,
      removedByDeletion,
      startPt,
      wasCollapsed,
    } = stepAnchorPointsThroughCommit(
      initialStart,
      initialEnd,
      commit,
      root,
      anchor,
      isHistoric
    );

    if (!startPt || !endPt) {
      if (removedByDeletion && !isHistoric) {
        if (
          commit.steps.some(
            (step) =>
              step.kind === 'spliceChildren' &&
              step.insert.length &&
              toDocRoot(step.root) === root
          )
        ) {
          st.localAnchors.set(id, reanchorStoredAnchor(ctx, anchor));
          anyChanged = true;
          continue;
        }
        const startBlockIdx = afterNodes.findIndex(
          (_n, idx) =>
            getElementIdForBlock(afterNodes, idx) === anchor.start.elementId
        );
        const fallbackIdx =
          startBlockIdx !== -1
            ? startBlockIdx
            : Math.min(startIdx, Math.max(0, afterNodes.length - 1));
        const fallbackBlock = afterNodes[fallbackIdx];
        const collapsedPos = {
          elementId: fallbackBlock
            ? getElementIdForBlock(afterNodes, fallbackIdx)
            : anchor.start.elementId,
          offset: fallbackBlock
            ? Math.min(
                anchor.start.offset,
                getPlainText([fallbackBlock]).length
              )
            : 0,
        };
        st.localAnchors.set(id, {
          ...anchor,
          end: collapsedPos,
          start: collapsedPos,
        });
        anyChanged = true;
        continue;
      }
      const reanchored = reanchorStoredAnchor(ctx, anchor);
      if (reanchored !== anchor) {
        st.localAnchors.set(id, reanchored);
        anyChanged = true;
      }
      continue;
    }

    if (!wasCollapsed && !collapsedInCommit) {
      const next = encodeCommentAnchorFromStream(
        streamForNodes(afterNodes, ctx.rootEd.state.schema),
        { anchor: startPt, focus: endPt },
        { revision: commentRevision(ctx.rootEd), root }
      );
      if (next) {
        if (
          !sameValue(next.start, anchor.start) ||
          !sameValue(next.end, anchor.end) ||
          next.quote.exact !== anchor.quote.exact ||
          startPt.path[0] !== startIdx ||
          endPt.path[0] !== endIdx
        ) {
          st.localAnchors.set(id, next);
          anyChanged = true;
        }
        continue;
      }
    }

    const nextStartBlockIdx = startPt.path[0] ?? 0;
    const nextEndBlockIdx = endPt.path[0] ?? 0;
    const nextStartBlock = afterNodes[nextStartBlockIdx];
    const nextEndBlock = afterNodes[nextEndBlockIdx];
    if (!nextStartBlock || !nextEndBlock) {
      const reanchored = reanchorStoredAnchor(ctx, anchor);
      if (reanchored !== anchor) {
        st.localAnchors.set(id, reanchored);
        anyChanged = true;
      }
      continue;
    }

    const nextStartId = getElementIdForBlock(afterNodes, nextStartBlockIdx);
    const nextEndId = getElementIdForBlock(afterNodes, nextEndBlockIdx);
    const nextStartOffset = getBlockOffsetForPoint(
      nextStartBlock,
      nextStartBlockIdx,
      startPt.path,
      startPt.offset
    );
    const nextEndOffset = getBlockOffsetForPoint(
      nextEndBlock,
      nextEndBlockIdx,
      endPt.path,
      endPt.offset
    );

    if (
      isHistoric &&
      wasCollapsed &&
      nextStartId === nextEndId &&
      nextStartOffset === nextEndOffset &&
      anchor.quote.exact
    ) {
      const reanchored = reanchorStoredAnchor(ctx, anchor);
      if (reanchored !== anchor) {
        st.localAnchors.set(id, reanchored);
        anyChanged = true;
        continue;
      }
    }

    if (
      nextStartId !== anchor.start.elementId ||
      nextEndId !== anchor.end.elementId ||
      nextStartOffset !== anchor.start.offset ||
      nextEndOffset !== anchor.end.offset
    ) {
      st.localAnchors.set(id, {
        ...anchor,
        end: { elementId: nextEndId, offset: nextEndOffset },
        start: { elementId: nextStartId, offset: nextStartOffset },
      });
      anyChanged = true;
    }
  }

  return anyChanged;
}

function mapAnchorsForSpliceTextCommit(
  ctx: CommentsApiContext,
  st: SessionCommentsState,
  commit: Commit,
  spliceSteps: readonly SpliceTextStep[],
  skipIds?: ReadonlyMap<string, CommentAnchor>
): boolean {
  let anyChanged = false;
  const touched = new Map<string | undefined, Set<string>>();
  const splicePathsByRoot = new Map<string | undefined, Path[]>();

  for (const step of spliceSteps) {
    const root = toDocRoot(step.root);
    const ids = touched.get(root) ?? new Set<string>();
    const paths = splicePathsByRoot.get(root) ?? [];
    paths.push(step.path);
    splicePathsByRoot.set(root, paths);
    const nodes = getRootChildrenFromDoc(commit.before, root);
    let node = nodes[step.path[0]];
    for (const index of step.path.slice(1)) {
      if (!isElementNode(node)) break;
      if (node.id) ids.add(node.id);
      node = node.children[index];
    }
    touched.set(root, ids);
  }

  for (const [id, anchor] of st.localAnchors) {
    if (skipIds?.has(id)) continue;
    const root = toDocRoot(anchor.root);
    const ids = touched.get(root);
    if (getSessionState(ctx).unresolved.has(anchor) || !ids) {
      continue;
    }
    const endpointTouched =
      ids.has(anchor.start.elementId) || ids.has(anchor.end.elementId);
    const before = getRootChildrenFromDoc(commit.before, root);
    let prev: ReturnType<typeof streamForNodes> | null = null;
    if (!endpointTouched) {
      if (anchor.start.elementId === anchor.end.elementId) continue;
      prev = streamForNodes(before, ctx.rootEd.state.schema);
      const startBlock = prev.blocksById.get(anchor.start.elementId)?.[0];
      const endBlock = prev.blocksById.get(anchor.end.elementId)?.[0];
      if (!startBlock || !endBlock) continue;
      const [loPath, hiPath] =
        pathCompare(startBlock.path, endBlock.path) <= 0
          ? [startBlock.path, endBlock.path]
          : [endBlock.path, startBlock.path];
      const rootPaths = splicePathsByRoot.get(root) ?? [];
      const interiorTouched = rootPaths.some(
        (stepPath) =>
          pathCompare(loPath, stepPath) <= 0 &&
          (pathCompare(stepPath, hiPath) <= 0 ||
            pathIsAncestor(hiPath, stepPath))
      );
      if (!interiorTouched) continue;
    }
    countWork('comments.resolve');
    if (root) countWork('comments.resolveNamed');
    prev ??= streamForNodes(before, ctx.rootEd.state.schema);
    const prior = resolveCommentAnchor(prev, anchor, {
      allowTier3: false,
      currentRevision: anchor.revision,
      root,
    });
    if (!prior) continue;

    let start: Point | null = prior.range.anchor;
    let end: Point | null = prior.range.focus;
    for (const step of spliceSteps) {
      if (toDocRoot(step.root) !== root) continue;
      start &&= mapPoint(start, step, root, 1);
      end &&= mapPoint(end, step, root, -1);
    }

    if (
      !start ||
      !end ||
      (pathEquals(start.path, end.path) && start.offset >= end.offset)
    ) {
      if (start && end) {
        const replaced = spliceSteps.find(
          (step) =>
            toDocRoot(step.root) === root &&
            pathEquals(step.path, prior.range.anchor.path) &&
            step.removed.length > 0 &&
            step.offset <= prior.range.anchor.offset &&
            step.offset + step.removed.length >= prior.range.focus.offset
        );
        const insertion =
          replaced &&
          spliceSteps.find(
            (step) =>
              toDocRoot(step.root) === root &&
              pathEquals(step.path, replaced.path) &&
              step.offset === replaced.offset &&
              step.insert.length > 0
          );
        if (replaced && insertion) {
          const stream = storedStream(ctx.rootEd, root);
          const next =
            replaced.removed === anchor.quote.exact
              ? encodeCommentAnchorFromStream(
                  stream,
                  {
                    anchor: {
                      ...prior.range.anchor,
                      offset: insertion.offset,
                    },
                    focus: {
                      ...prior.range.focus,
                      offset: insertion.offset + insertion.insert.length,
                    },
                  },
                  { root }
                )
              : recoverCommentQuote(stream, anchor);
          st.localAnchors.set(id, next ?? anchor);
        } else {
          st.localAnchors.set(id, { ...anchor, end: anchor.start });
        }
        anyChanged = true;
      }
      continue;
    }

    const next = encodeCommentAnchorFromStream(
      storedStream(ctx.rootEd, root),
      { anchor: start, focus: end },
      { revision: commentRevision(ctx.rootEd), root }
    );
    if (
      !next ||
      (sameValue(anchor.start, next.start) &&
        sameValue(anchor.end, next.end) &&
        anchor.quote.exact === next.quote.exact)
    ) {
      continue;
    }
    st.localAnchors.set(id, next);
    anyChanged = true;
  }

  return anyChanged;
}

export function mapLocalAnchorsForCommit(
  ctx: CommentsApiContext,
  commit: Commit,
  skipIds?: ReadonlyMap<string, CommentAnchor>
): boolean {
  const st = getSessionState(ctx);
  if (st.localAnchors.size === 0 || commit.steps.length === 0) return false;

  const hasStructuralStep = commit.steps.some(
    (step) =>
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes' ||
      step.kind === 'spliceChildren' ||
      step.kind === 'moveNode'
  );
  const spliceSteps = commit.steps.filter(
    (step): step is SpliceTextStep => step.kind === 'spliceText'
  );
  if (!hasStructuralStep && spliceSteps.length === 0) return false;

  if (
    commit.changed.hasAny('replace') ||
    isReplaceAllCommit(commit, hasStructuralStep) ||
    commit.tags.includes('collaboration-snapshot')
  ) {
    return remapAnchorsAfterReplace(ctx, st, skipIds);
  }

  if (hasStructuralStep) {
    const isHistoric =
      commit.tags.includes('historic') ||
      commit.meta.origin === 'history:undo' ||
      commit.meta.origin === 'history:redo';
    return mapAnchorsForStructuralCommit(ctx, st, commit, isHistoric, skipIds);
  }

  return mapAnchorsForSpliceTextCommit(ctx, st, commit, spliceSteps, skipIds);
}

export function tryCarryCollapsedComments(
  ctx: CommentsApiContext,
  commit: Commit,
  st: SessionCommentsState,
  collapsedInThisCommit: ReadonlySet<string>
): boolean {
  if (st.carriedCutThreadIds.size === 0) return false;
  const origin = commit.meta.origin ?? '';
  const isPasteOrDrop =
    origin === 'clipboard:paste' ||
    origin.includes('paste') ||
    origin.includes('drop') ||
    origin.includes('drag') ||
    commit.tags.includes('paste') ||
    commit.tags.includes('drop') ||
    collapsedInThisCommit.size > 0;
  if (!isPasteOrDrop) return false;

  let anyCarried = false;
  for (const id of [...st.carriedCutThreadIds]) {
    const anchor = st.localAnchors.get(id);
    if (!anchor || !isAnchorCollapsed(anchor)) {
      st.carriedCutThreadIds.delete(id);
      continue;
    }
    const { exact } = anchor.quote;
    if (!exact) {
      st.carriedCutThreadIds.delete(id);
      continue;
    }
    const docRoot = toDocRoot(anchor.root);
    const beforeNodes = getRootChildrenFromDoc(commit.before, docRoot);
    const afterNodes = getRootChildrenFromDoc(commit.after, docRoot);

    // Map before blocks by elementId for accurate diffing even if blocks shifted.
    const beforeTextById = new Map<string, string>();
    for (let i = 0; i < beforeNodes.length; i += 1) {
      beforeTextById.set(
        getElementIdForBlock(beforeNodes, i),
        getPlainText([beforeNodes[i]])
      );
    }

    for (let b = 0; b < afterNodes.length; b += 1) {
      const afterBlock = afterNodes[b];
      const afterId = getElementIdForBlock(afterNodes, b);
      const afterText = getPlainText([afterBlock]);
      const beforeText = beforeTextById.get(afterId) ?? '';
      const diff = extractInsertedSpanInBlock(beforeText, afterText);
      if (!diff) continue;
      const relIdx = diff.inserted.indexOf(exact);
      if (relIdx === -1) continue;
      const nextStart = diff.startOffset + relIdx;
      const nextEnd = nextStart + exact.length;
      const currentRevision = commentRevision(ctx.rootEd);
      const landed = {
        ...anchor,
        end: { elementId: afterId, offset: nextEnd },
        start: { elementId: afterId, offset: nextStart },
        revision: currentRevision,
      };
      const stream = storedStream(ctx.rootEd, anchor.root);
      const resolved = resolveCommentAnchor(stream, landed, {
        allowTier3: false,
        currentRevision,
        root: anchor.root,
      });
      const encoded = resolved
        ? encodeCommentAnchorFromStream(stream, resolved.range, {
            revision: currentRevision,
            root: anchor.root,
          })
        : null;
      st.localAnchors.set(
        id,
        encoded ?? reanchorStoredAnchor(ctx, landed, false)
      );
      st.carriedCutThreadIds.delete(id);
      anyCarried = true;
      break;
    }
  }
  return anyCarried;
}
