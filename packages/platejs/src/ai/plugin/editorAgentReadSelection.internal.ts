import {
  authoredChange,
  authoredThreadRange,
  authoredThreads,
} from '../../authored';
import {
  blocksIn,
  elementOf,
  ends,
  hasPlugin,
  isCollapsed,
  rangeOf,
  selectionOf,
  span,
  textOf,
} from '../../core';
import {
  isLensPathPrunedContainer,
  isSpanHiddenByLens,
} from './aiDraftRuntime.internal';
import {
  type IndexPath as Path,
  isNodeSelection,
  normalizeRoot,
  pathOfBlock,
  plainTextOfNode,
  selectionRootOf,
} from './aiTree.internal';
import {
  getProposedBlock,
  isChangeVisible,
  type ProposedBlockContext,
  resolveBlockId,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type { EditorReadSelection } from './editorAgentTypes.internal';

export const readVisibleSelection = (
  ctx: EditorAgentRuntimeContext,
  proposedContext: ProposedBlockContext,
  maxChars: number
): Readonly<{
  selection: EditorReadSelection | null;
  truncated: boolean;
}> => {
  const { editor, lensOption, pinnedRoot } = ctx;
  const selection = selectionOf(editor);
  if (!selection) return { selection: null, truncated: false };

  const normalizedPinned = normalizeRoot(pinnedRoot);
  const selRoot = selectionRootOf(selection);
  if (selRoot !== normalizedPinned) {
    return { selection: null, truncated: false };
  }

  if (isNodeSelection(selection)) {
    const blockIds: string[] = [];
    const textParts: string[] = [];
    let totalChars = 0;
    let truncated = false;
    const seen = new Set<string>();

    for (const key of selection.keys) {
      const blk = elementOf(editor, key);
      if (!blk) continue;
      if (normalizeRoot(blk.root) !== normalizedPinned) {
        return { selection: null, truncated: false };
      }
      const path = pathOfBlock(editor, blk);
      if (path.length === 0) continue;
      if (
        isLensPathPrunedContainer(editor, path, normalizedPinned, lensOption)
      ) {
        return { selection: null, truncated: false };
      }

      const proposed = getProposedBlock(
        editor,
        blk.node,
        path,
        pinnedRoot,
        proposedContext,
        lensOption
      );
      if (!proposed) continue;

      const blockId = resolveBlockId(editor, blk.node, path, normalizedPinned);
      if (blockId && !seen.has(blockId)) {
        seen.add(blockId);
        blockIds.push(blockId);
      }

      const part = plainTextOfNode(proposed);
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

  const range = rangeOf(selection);
  if (!range) return { selection: null, truncated: false };

  const selectedBlocks = blocksIn(editor, range);
  if (selectedBlocks.length === 0) {
    return { selection: null, truncated: false };
  }

  const blockIds: string[] = [];
  const seen = new Set<string>();

  for (const blk of selectedBlocks) {
    const path = pathOfBlock(editor, blk);
    if (path.length === 0) continue;
    if (isLensPathPrunedContainer(editor, path, normalizedPinned, lensOption)) {
      return { selection: null, truncated: false };
    }
    const blockId = resolveBlockId(editor, blk.node, path, normalizedPinned);
    if (blockId && !seen.has(blockId)) {
      seen.add(blockId);
      blockIds.push(blockId);
    }
  }

  if (isCollapsed(range)) {
    return {
      selection: Object.freeze({
        blockIds: Object.freeze(blockIds),
        collapsed: true,
      }),
      truncated: false,
    };
  }

  const { from, to } = ends(range);
  let rawText: string;
  if (proposedContext.dirtyTopLevelIndices !== null) {
    const parts: string[] = [];
    for (let i = 0; i < selectedBlocks.length; i += 1) {
      const blk = selectedBlocks[i];
      const path = pathOfBlock(editor, blk);
      const proposed = getProposedBlock(
        editor,
        blk.node,
        path,
        pinnedRoot,
        proposedContext,
        lensOption
      );
      if (!proposed) continue;
      let text = plainTextOfNode(proposed);
      if (i === 0 && from > blk.start) {
        const prefixLen = textOf(
          editor,
          span(blk.start, Math.min(from, blk.end), blk.root)
        ).length;
        text = text.slice(prefixLen);
      }
      if (i === selectedBlocks.length - 1 && to < blk.end) {
        const suffixLen = textOf(
          editor,
          span(Math.max(to, blk.start), blk.end, blk.root)
        ).length;
        if (suffixLen > 0) {
          text = text.slice(0, Math.max(0, text.length - suffixLen));
        }
      }
      parts.push(text);
    }
    rawText = parts.join('\n');
  } else {
    rawText = textOf(editor, range);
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
  const { commentsEnabled, editor, lensOption, pinnedRoot } = ctx;
  if (!commentsEnabled || !hasPlugin(editor, 'authored')) return null;

  const openThreads = authoredThreads(editor, { resolved: false });
  if (openThreads.length === 0) return () => 0;

  const normalizedPinned = normalizeRoot(pinnedRoot);
  const counts = new Map<string, number>();

  const recordSpan = (range: ReturnType<typeof span>, touched: Set<string>) => {
    if (
      normalizeRoot(selectionRootOf({ kind: 'text', range })) !==
      normalizedPinned
    ) {
      return;
    }
    for (const blk of blocksIn(editor, range)) {
      const p = pathOfBlock(editor, blk);
      for (let len = 1; len <= p.length; len += 1) {
        touched.add(p.slice(0, len).join('.'));
      }
    }
  };

  for (const thread of openThreads) {
    const touched = new Set<string>();
    const range = authoredThreadRange(editor, thread.id);
    if (range && !isSpanHiddenByLens(editor, range, pinnedRoot, lensOption)) {
      recordSpan(range, touched);
    }
    if (touched.size === 0 && thread.changeId) {
      const change = authoredChange(editor, thread.changeId);
      if (change && isChangeVisible(change, pinnedRoot, editor, lensOption)) {
        for (const part of change.parts) {
          recordSpan(part.base, touched);
        }
      }
    }
    for (const key of touched) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return (path: Path): number => counts.get(path.join('.')) ?? 0;
};
