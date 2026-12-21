import {
  type Descendant,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  RangeApi,
  type Selection,
  SelectionApi,
} from '../../core';
import {
  encodeCommentAnchorFromStream,
  resolveCommentAnchor,
} from '../../interchange/comment-anchor.internal';
import { snapshotComment } from './admission';
import { commentRangeInView, isAnchorCollapsed, readStream } from './anchors';
import {
  collectTextLeavesInDoc,
  findBlockIndexByElementId,
  getRootNodes,
  orderRangeEndpoints,
  readAuthoredChangeBridge,
  resolveChangeTarget,
  toDocRoot,
} from './outcomes';
import {
  type CommentsApiContext,
  getSessionState,
  getStoredThread,
  listThreads,
  notifyActive,
  readAnchorsRecord,
} from './state';
import type { CommentAnchor, CommentAnchors, CommentAttachment } from './types';

function extractLeafCommentIds(leaf: Descendant | null): string[] {
  if (!leaf || !isTextNode(leaf) || leaf.text.length === 0) return [];
  const ids: string[] = [];
  for (const k of Object.keys(leaf)) {
    if (k.startsWith('comment_') && leaf[k]) {
      ids.push(k.slice('comment_'.length));
    }
  }
  return ids;
}

function addLeafIds(leaf: Descendant | null, target: Set<string>): void {
  for (const id of extractLeafCommentIds(leaf)) target.add(id);
}

function makeAttached(
  elementId: string | null,
  quote: string,
  range: Range
): CommentAttachment {
  return {
    elementId,
    quote,
    range: snapshotComment({ anchor: range.anchor, focus: range.focus }),
    status: 'attached',
    type: 'range',
  };
}

export function readCommentAnchors(ctx: CommentsApiContext): CommentAnchors {
  const anchors = readAnchorsRecord(ctx);
  const saved = getSessionState(ctx).lastEncoded;
  const out: Record<string, CommentAnchor> = Object.create(null);
  for (const [id, anchor] of Object.entries(anchors)) {
    out[id] = saved.get(anchor) ?? anchor;
  }
  return out;
}

export function readThreadAttachment(
  ctx: CommentsApiContext,
  id: string
): CommentAttachment | null {
  const thread = getStoredThread(ctx, id);
  if (!thread) return null;
  if (thread.target.type === 'change') {
    return resolveChangeTarget(ctx.ed, thread.target);
  }
  const storedAnchor = readAnchorsRecord(ctx)[id];
  const root = toDocRoot(storedAnchor?.root);
  if (!root && toDocRoot(ctx.ed.read.view.root())) {
    return { status: 'unavailable', type: 'range' };
  }
  const rootNodes = getRootNodes(ctx.ed, root);
  const markKey = `comment_${id}`;
  const allMarkedLeaves = collectTextLeavesInDoc(rootNodes).filter(({ node }) =>
    Boolean(node[markKey])
  );
  const nonEmptyMarkedLeaves = allMarkedLeaves.filter(
    ({ node }) => node.text.length > 0
  );
  const markedLeaves =
    nonEmptyMarkedLeaves.length > 0 ? nonEmptyMarkedLeaves : allMarkedLeaves;
  if (markedLeaves.length > 0) {
    const first = markedLeaves[0];
    const last = markedLeaves.at(-1) ?? first;
    const blockNode = rootNodes[first.path[0] ?? 0];
    const elementId =
      blockNode && isElementNode(blockNode) && typeof blockNode.id === 'string'
        ? blockNode.id
        : (storedAnchor?.start.elementId ?? null);
    return makeAttached(
      elementId,
      markedLeaves.map((l) => l.node.text).join(''),
      {
        anchor: {
          offset: 0,
          path: first.path,
          ...(root ? { root } : {}),
        },
        focus: {
          offset: last.node.text.length,
          path: last.path,
          ...(root ? { root } : {}),
        },
      }
    );
  }
  if (storedAnchor && !isAnchorCollapsed(storedAnchor)) {
    const stream = readStream(ctx.ed, root);
    const range = getSessionState(ctx).unresolved.has(storedAnchor)
      ? resolveCommentAnchor(stream, storedAnchor, {
          allowTier3: false,
          root,
        })?.range
      : commentRangeInView(ctx.ed, storedAnchor);
    if (range) {
      getSessionState(ctx).unresolved.delete(storedAnchor);
      const encoded = encodeCommentAnchorFromStream(stream, range, {
        root,
      });
      return makeAttached(
        encoded?.start.elementId ?? storedAnchor.start.elementId,
        encoded?.quote.exact ?? storedAnchor.quote.exact,
        range
      );
    }
  }
  return { status: 'unavailable', type: 'range' };
}

export function findCommentIdsAt(
  ctx: CommentsApiContext,
  location: Path | Point | Range | Selection | NodeKey | string | null
): readonly string[] {
  if (!location) return [];
  const found = new Set<string>();
  const addFromPath = (p: Path, rawRoot?: string, offset?: number) => {
    const scoped = toDocRoot(ctx.ed.read.view.root());
    const root = toDocRoot(rawRoot ?? ctx.ed.read.view.root());
    if (
      scoped &&
      root !== scoped &&
      (ctx.documentView || readAuthoredChangeBridge(ctx.ed)?.view?.()?.preview)
    ) {
      return;
    }
    const node = ctx.ed.read.node(p, root);
    if (node) {
      if (isTextNode(node)) {
        addLeafIds(node, found);
      } else if (isElementNode(node)) {
        for (const leaf of collectTextLeavesInDoc([node], p)) {
          addLeafIds(leaf.node, found);
        }
      }
    }
    const blockIdx = p[0];
    if (blockIdx === undefined) return;
    const rootNodes = getRootNodes(ctx.ed, root);
    const blockNode = rootNodes[blockIdx];
    if (!blockNode) return;
    for (const thread of listThreads(ctx)) {
      if (thread.resolution !== null || thread.resolved) continue;
      if (found.has(thread.id)) continue;
      const att = readThreadAttachment(ctx, thread.id);
      if (!att || att.status !== 'attached' || att.type !== 'range') {
        continue;
      }
      if (toDocRoot(SelectionApi.root(att.range)) !== (root ?? undefined)) {
        continue;
      }
      const [attStart, attEnd] = orderRangeEndpoints(att.range);
      if (
        pathCompare(p, attStart.path.slice(0, p.length)) < 0 ||
        pathCompare(p, attEnd.path) > 0
      ) {
        continue;
      }
      if (offset !== undefined) {
        if (pathEquals(p, attStart.path) && offset < attStart.offset) {
          continue;
        }
        if (pathEquals(p, attEnd.path) && offset > attEnd.offset) {
          continue;
        }
      }
      found.add(thread.id);
    }
  };

  if (typeof location === 'string') {
    const idx = findBlockIndexByElementId(ctx.ed.read.children(), location);
    if (idx !== -1) addFromPath([idx]);
  } else if (Array.isArray(location)) {
    addFromPath(location as Path);
  } else if (typeof location === 'object') {
    if ('path' in location && Array.isArray(location.path)) {
      addFromPath(
        location.path,
        location.root ?? undefined,
        'offset' in location && typeof location.offset === 'number'
          ? location.offset
          : undefined
      );
    } else if ('anchor' in location && location.anchor) {
      const root = SelectionApi.root(location);
      const [start, end] = RangeApi.edges(location);
      for (const leaf of collectTextLeavesInDoc(getRootNodes(ctx.ed, root))) {
        if (
          pathCompare(leaf.path, start.path) >= 0 &&
          pathCompare(leaf.path, end.path) <= 0
        ) {
          addLeafIds(leaf.node, found);
        }
      }
      addFromPath(start.path, root, start.offset);
    }
  }
  return [...found];
}

export function readPendingRange(ctx: CommentsApiContext): Range | null {
  const { pendingRangeState, pendingAnchor } = getSessionState(ctx);
  if (ctx.documentView || !pendingRangeState) return null;
  return pendingAnchor && readAuthoredChangeBridge(ctx.ed)?.view?.()?.preview
    ? commentRangeInView(ctx.ed, pendingAnchor)
    : pendingRangeState;
}

export function setActiveComments(
  ctx: CommentsApiContext,
  ids: readonly string[] | string | null
): void {
  if (ctx.documentView) return;
  const nextIds = (
    ids === null ? [] : typeof ids === 'string' ? [ids] : ids
  ).filter((id) => getStoredThread(ctx, id));
  const prevIds = ctx.presentation.ids;
  if (
    prevIds.length === nextIds.length &&
    prevIds.every((id, idx) => id === nextIds[idx])
  ) {
    return;
  }

  ctx.presentation.ids = Object.freeze(nextIds);
  notifyActive(ctx);
}
