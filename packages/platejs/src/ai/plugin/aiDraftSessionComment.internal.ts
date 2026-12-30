import {
  type Block,
  blocksIn,
  byId,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  isCollapsed,
  type NodeKey,
  span,
  type Span,
} from '../../core';
import {
  type AIDraftCommentMatch,
  type AIDraftRangeAnchor,
  normalizeWithIndexMap,
  stripMarkdownSyntax,
} from './aiDraftSessionHelpers.internal';
import {
  blockAtPath,
  collectTextLeavesWithPositions,
  type IndexPath as Path,
  normalizeRoot,
  pathOfBlock,
  topLevelBlocks,
} from './aiTree.internal';

export interface AIDraftCommentContext {
  readonly confinedEditor: Editor | null;
  readonly editor: Editor;
  readonly lockedBlockKeys: ReadonlyMap<string, NodeKey>;
  readonly pinnedRoot: string | undefined;
  readonly resolveOrderedTargets: (
    host?: Editor
  ) => Array<readonly [ElementNode, Path]> | null;
  readonly selectionAnchor: AIDraftRangeAnchor | null;
  readonly tableCellAllowlist: ReadonlyMap<string, NodeKey>;
  readonly targetNodeKeys: readonly NodeKey[];
}

export const findDraftCommentRange = (
  ctx: AIDraftCommentContext,
  match: AIDraftCommentMatch
): Span | null => {
  const {
    confinedEditor,
    editor,
    lockedBlockKeys,
    pinnedRoot,
    resolveOrderedTargets,
    selectionAnchor,
    tableCellAllowlist,
  } = ctx;
  const query = match.content;

  if (!query || query.trim().length === 0) return null;
  if (!confinedEditor) return null;

  const normalizedRoot = normalizeRoot(pinnedRoot);
  const segments: Array<{
    basePos: number;
    startInFlat: number;
    text: string;
  }> = [];
  let flat = '';

  const appendBlockTexts = (blk: Block, clipFrom?: number, clipTo?: number) => {
    const leaves = collectTextLeavesWithPositions(editor.state, blk);
    let addedAny = false;

    for (const leaf of leaves) {
      const leafStart = leaf.pos;
      const leafEnd = leaf.pos + leaf.node.text.length;
      if (clipFrom !== undefined && leafEnd < clipFrom) continue;
      if (clipTo !== undefined && leafStart > clipTo) continue;

      const lo = clipFrom !== undefined ? Math.max(0, clipFrom - leafStart) : 0;
      const hi =
        clipTo !== undefined
          ? Math.min(leaf.node.text.length, clipTo - leafStart)
          : leaf.node.text.length;
      if (hi < lo) continue;

      const sliceText = leaf.node.text.slice(lo, hi);

      if (!addedAny && flat.length > 0) {
        flat += '\n';
      }
      addedAny = true;

      segments.push({
        basePos: leafStart + lo,
        startInFlat: flat.length,
        text: sliceText,
      });
      flat += sliceText;
    }
  };

  if (match.blockRef) {
    const pinnedKey =
      lockedBlockKeys.get(match.blockRef) ??
      tableCellAllowlist.get(match.blockRef);
    let targetBlk: Block | null = null;

    if (pinnedKey) {
      targetBlk = elementOf(editor, pinnedKey);
    } else {
      const idKey = byId(editor, match.blockRef, normalizedRoot);
      if (idKey) {
        targetBlk = elementOf(editor, idKey);
      } else {
        targetBlk = elementOf(editor, match.blockRef as NodeKey);
      }
    }

    if (targetBlk) {
      const startPath = pathOfBlock(editor, targetBlk);
      const parentPath = startPath.slice(0, -1);
      const startIndex = startPath.at(-1) ?? 0;

      if (parentPath.length === 0) {
        const tops = topLevelBlocks(editor, normalizedRoot);
        for (let idx = startIndex; idx < tops.length; idx += 1) {
          appendBlockTexts(tops[idx]);
        }
      } else {
        const parentBlk = blockAtPath(editor, parentPath, normalizedRoot);
        const childCount = parentBlk?.node.children.length ?? 0;
        for (let idx = startIndex; idx < childCount; idx += 1) {
          const sib = blockAtPath(editor, [...parentPath, idx], normalizedRoot);
          if (sib) appendBlockTexts(sib);
        }
      }
    }
  } else if (selectionAnchor) {
    const liveRange = selectionAnchor.resolve();
    if (!liveRange || isCollapsed(liveRange)) return null;

    const { from, to } = ends(liveRange);
    for (const blk of blocksIn(editor, liveRange)) {
      appendBlockTexts(blk, from, to);
    }
  } else {
    const targets = resolveOrderedTargets(editor) ?? [];
    for (const [, path] of targets) {
      const blk = blockAtPath(editor, path, normalizedRoot);
      if (blk) appendBlockTexts(blk);
    }
  }

  if (segments.length === 0 || flat.length === 0) return null;

  let matchStart = flat.indexOf(query);
  let matchEnd = matchStart !== -1 ? matchStart + query.length : -1;

  if (matchStart === -1) {
    const strippedQuery = stripMarkdownSyntax(query);
    const normalizedQuery = normalizeWithIndexMap(strippedQuery).normalized;

    if (normalizedQuery.length > 0) {
      const normalizedFlat = normalizeWithIndexMap(flat);
      const normIndex = normalizedFlat.normalized.indexOf(normalizedQuery);

      if (normIndex !== -1) {
        const startOriginal = normalizedFlat.map[normIndex];
        const endOriginal =
          normalizedFlat.map[normIndex + normalizedQuery.length - 1];

        if (startOriginal !== undefined && endOriginal !== undefined) {
          matchStart = startOriginal;
          matchEnd = endOriginal + 1;
        }
      }
    }
  }

  if (matchStart === -1 || matchEnd <= matchStart) return null;

  const toPos = (flatIndex: number, preferEnd: boolean): number | null => {
    for (const segment of segments) {
      const segEnd = segment.startInFlat + segment.text.length;

      if (preferEnd) {
        if (flatIndex >= segment.startInFlat && flatIndex <= segEnd) {
          return segment.basePos + (flatIndex - segment.startInFlat);
        }
      } else if (flatIndex >= segment.startInFlat && flatIndex < segEnd) {
        return segment.basePos + (flatIndex - segment.startInFlat);
      }
    }

    if (preferEnd) {
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        const segment = segments[index];
        if (segment && segment.startInFlat <= flatIndex) {
          return segment.basePos + segment.text.length;
        }
      }
    } else {
      for (const segment of segments) {
        if (segment.startInFlat >= flatIndex) {
          return segment.basePos;
        }
      }
    }

    return null;
  };

  const fromPos = toPos(matchStart, false);
  const toPosVal = toPos(matchEnd, true);

  if (fromPos === null || toPosVal === null) return null;

  return span(fromPos, toPosVal, normalizedRoot);
};
