import { authoredReviewOf } from '../../authored';
import {
  CommentsPort,
  hasPlugin,
  isElementNode,
  isTextNode,
  nodesBlock,
  nodesBlocks,
  nodesEntries,
  nodeText,
  type Path,
  pathEquals,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  selectionNodeEntries,
  selectionRoot as plateSelectionRoot,
  textString,
} from '../../core';
import { isLensPathPrunedContainer } from './aiDraftRuntime.internal';
import {
  getProposedBlock,
  inspectCommentThreadVisibility,
  isBlockPotentiallyDirty,
  isRangeTouchingPath,
  type ProposedBlockContext,
  resolveBlockId,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type {
  CommentAttachment,
  CommentThread,
  EditorReadSelection,
} from './editorAgentTypes.internal';

export const readVisibleSelection = (
  ctx: EditorAgentRuntimeContext,
  proposedContext: ProposedBlockContext,
  maxChars: number
): Readonly<{
  selection: EditorReadSelection | null;
  truncated: boolean;
}> => {
  const { editor, pinnedRoot } = ctx;
  const selectedNodes = selectionNodeEntries(editor);

  if (selectedNodes.length > 0) {
    const rawSelection = selectionGet(editor);
    const selectionRoot =
      (rawSelection ? plateSelectionRoot(rawSelection) : editor.state.root) ??
      'main';

    if (selectionRoot !== (pinnedRoot ?? 'main')) {
      return { selection: null, truncated: false };
    }

    const blockIds: string[] = [];
    const textParts: string[] = [];
    let totalChars = 0;
    let truncated = false;
    const seen = new Set<string>();

    for (const [node, path] of selectedNodes) {
      if (!isElementNode(node)) continue;
      if (isLensPathPrunedContainer(editor, path, pinnedRoot)) {
        return { selection: null, truncated: false };
      }

      const proposed = getProposedBlock(
        editor,
        node,
        path,
        pinnedRoot,
        proposedContext
      );
      if (!proposed) continue;

      const blockId = resolveBlockId(editor, node);
      if (blockId && !seen.has(blockId)) {
        seen.add(blockId);
        blockIds.push(blockId);
      }

      const part = nodeText(proposed);
      if (part.length > 0) {
        const remaining = Math.max(0, maxChars - totalChars);
        if (remaining === 0) {
          truncated = true;
        } else {
          const slice = part.slice(0, remaining);
          if (slice.length < part.length) truncated = true;
          textParts.push(slice);
          totalChars += slice.length;
        }
      }
    }

    if (blockIds.length === 0) {
      return { selection: null, truncated: false };
    }

    const text = textParts.join('\n');
    return {
      selection: Object.freeze({
        blockIds: Object.freeze(blockIds),
        collapsed: false,
        ...(text.length > 0 ? { text } : {}),
      }),
      truncated,
    };
  }

  const selection = selectionGet(editor);
  if (!selection) return { selection: null, truncated: false };

  const selectionRoot = plateSelectionRoot(selection) ?? 'main';
  if (selectionRoot !== (pinnedRoot ?? 'main')) {
    return { selection: null, truncated: false };
  }

  const selectedBlocks = [...nodesBlocks(editor, { at: selection })];
  if (selectedBlocks.length === 0) {
    return { selection: null, truncated: false };
  }

  const blockIds: string[] = [];
  const seen = new Set<string>();
  let anyDirty = false;

  for (const [node, path] of selectedBlocks) {
    if (isLensPathPrunedContainer(editor, path, pinnedRoot)) {
      return { selection: null, truncated: false };
    }
    if (isBlockPotentiallyDirty(node, path, proposedContext)) {
      anyDirty = true;
    }
    const blockId = resolveBlockId(editor, node);
    if (blockId && !seen.has(blockId)) {
      seen.add(blockId);
      blockIds.push(blockId);
    }
  }

  if (rangeIsCollapsed(selection)) {
    return {
      selection: Object.freeze({
        blockIds: Object.freeze(blockIds),
        collapsed: true,
      }),
      truncated: false,
    };
  }

  let rawText = '';
  if (!anyDirty) {
    rawText = textString(editor, selection);
  } else {
    const hasAuthored = hasPlugin(editor, 'authored');
    const [start, end] = rangeEdges(selection);
    const parts: string[] = [];
    let lastBlockPath: Path | null = null;

    for (const [textNode, textPath] of nodesEntries(editor, {
      at: selection,
      match: isTextNode,
    })) {
      if (hasAuthored) {
        let deleted = false;
        for (const [levelNode] of nodesEntries(editor, { at: textPath })) {
          const review = authoredReviewOf(editor, levelNode);
          if (
            review.hidden ||
            review.marks.some((mark) => mark.kind === 'delete')
          ) {
            deleted = true;
            break;
          }
        }
        if (deleted) continue;
      }

      const blockPath =
        nodesBlock(editor, { at: textPath })?.[1] ?? textPath.slice(0, -1);
      if (lastBlockPath && !pathEquals(lastBlockPath, blockPath)) {
        parts.push('\n');
      }
      lastBlockPath = blockPath;

      const sliceStart = pathEquals(textPath, start.path) ? start.offset : 0;
      const sliceEnd = pathEquals(textPath, end.path)
        ? end.offset
        : textNode.text.length;
      parts.push(textNode.text.slice(sliceStart, sliceEnd));
    }
    rawText = parts.join('');
  }

  const truncated = rawText.length > maxChars;
  const text = truncated ? rawText.slice(0, maxChars) : rawText;

  return {
    selection: Object.freeze({
      blockIds: Object.freeze(blockIds),
      collapsed: false,
      text,
    }),
    truncated,
  };
};

export const createOpenCommentsCounter = (
  ctx: EditorAgentRuntimeContext
): ((path: Path) => number) | null => {
  const { commentsEnabled, editor, hasLens, pinnedRoot } = ctx;
  if (!commentsEnabled) return null;

  const commentsPort = editor.getPort(CommentsPort);
  if (!hasPlugin(editor, 'comments') || !commentsPort) return null;

  const visibilityCache = new Map<string, boolean>();
  const openChangeThreads: Array<
    Readonly<{ id: string; ranges: readonly Range[] }>
  > = [];

  for (const thread of commentsPort.getThreads(
    editor
  ) as readonly CommentThread[]) {
    if (thread.resolution !== null || thread.target.type !== 'change') {
      continue;
    }
    const attachment = commentsPort.attachment(editor, thread.id) as
      | CommentAttachment
      | null
      | undefined;
    if (
      !attachment ||
      attachment.type !== 'change' ||
      attachment.ranges.length === 0
    ) {
      continue;
    }

    const visibility = inspectCommentThreadVisibility(
      editor,
      thread,
      attachment,
      hasLens,
      pinnedRoot
    );
    visibilityCache.set(thread.id, visibility.visible);
    if (visibility.visible) {
      openChangeThreads.push({ id: thread.id, ranges: attachment.ranges });
    }
  }

  const isVisibleOpenRangeThread = (threadId: string): boolean => {
    const cached = visibilityCache.get(threadId);
    if (cached !== undefined) return cached;

    const thread = commentsPort.getThread(editor, threadId) as
      | CommentThread
      | undefined;
    if (!thread || thread.resolution !== null) {
      visibilityCache.set(threadId, false);
      return false;
    }

    const attachment = commentsPort.attachment(editor, threadId) as
      | CommentAttachment
      | null
      | undefined;
    const { visible } = inspectCommentThreadVisibility(
      editor,
      thread,
      attachment,
      hasLens,
      pinnedRoot
    );
    visibilityCache.set(threadId, visible);
    return visible;
  };

  return (path: Path): number => {
    const matchingIds = new Set<string>();
    for (const id of commentsPort.idsAt(editor, path)) {
      if (isVisibleOpenRangeThread(id)) matchingIds.add(id);
    }
    for (const item of openChangeThreads) {
      if (
        item.ranges.some((range) =>
          isRangeTouchingPath(range, path, pinnedRoot)
        )
      ) {
        matchingIds.add(item.id);
      }
    }
    return matchingIds.size;
  };
};
