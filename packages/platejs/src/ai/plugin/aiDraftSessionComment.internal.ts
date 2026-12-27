import {
  childrenGet,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  nodesBlocks,
  nodesById,
  nodesEntries,
  nodesGet,
  nodeTexts,
  type Path,
  pathCompare,
  pathEquals,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
} from '../../core';
import {
  type AIDraftCommentMatch,
  type AIDraftRangeAnchor,
  normalizeWithIndexMap,
  stripMarkdownSyntax,
} from './aiDraftSessionHelpers.internal';

export interface AIDraftCommentContext {
  readonly confinedEditor: Editor | null;
  readonly getRootView: () => Editor;
  readonly lockedBlockKeys: ReadonlyMap<string, NodeKey>;
  readonly pinnedRoot: string | undefined;
  readonly resolveOrderedTargets: (
    view: Editor
  ) => Array<readonly [ElementNode, Path]> | null;
  readonly selectionAnchor: AIDraftRangeAnchor | null;
  readonly tableCellAllowlist: ReadonlyMap<string, NodeKey>;
  readonly targetNodeKeys: readonly NodeKey[];
}

export const findDraftCommentRange = (
  ctx: AIDraftCommentContext,
  match: AIDraftCommentMatch
): Range | null => {
  const {
    confinedEditor,
    getRootView,
    lockedBlockKeys,
    pinnedRoot,
    resolveOrderedTargets,
    selectionAnchor,
    tableCellAllowlist,
  } = ctx;
  const query = match.content;

  if (!query || query.trim().length === 0) return null;

  const rootView = getRootView();
  const segments: Array<{
    baseOffset: number;
    path: Path;
    startInFlat: number;
    text: string;
  }> = [];
  let flat = '';

  if (!confinedEditor) return null;

  const appendBlockTexts = (
    node: ElementNode,
    blockPath: Path,
    clipStart?: Readonly<{ offset: number; path: Path }>,
    clipEnd?: Readonly<{ offset: number; path: Path }>
  ) => {
    let addedAny = false;

    for (const [textNode, relPath] of nodeTexts(node)) {
      const leafPath = [...blockPath, ...relPath];

      if (clipStart && pathCompare(leafPath, clipStart.path) < 0) {
        continue;
      }
      if (clipEnd && pathCompare(leafPath, clipEnd.path) > 0) {
        continue;
      }

      const startOffset =
        clipStart && pathEquals(leafPath, clipStart.path)
          ? Math.min(clipStart.offset, textNode.text.length)
          : 0;
      const endOffset =
        clipEnd && pathEquals(leafPath, clipEnd.path)
          ? Math.min(clipEnd.offset, textNode.text.length)
          : textNode.text.length;

      if (endOffset < startOffset) continue;

      const sliceText = textNode.text.slice(startOffset, endOffset);

      if (!addedAny && flat.length > 0) {
        flat += '\n';
      }
      addedAny = true;

      segments.push({
        baseOffset: startOffset,
        path: leafPath,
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
    const activeRoot = rootView.state.root ?? 'main';
    let entry: readonly [ElementNode, Path] | undefined;

    if (pinnedKey) {
      const byKey = nodesGet(rootView, pinnedKey, {
        match: isElementNode,
      });

      if (byKey && isElementNode(byKey[0])) {
        entry = [byKey[0], byKey[1]];
      }
    } else {
      const byId = nodesById(rootView, match.blockRef);

      if (
        byId &&
        isElementNode(byId.node) &&
        (byId.root ?? 'main') === activeRoot
      ) {
        entry = [byId.node, byId.path];
      } else {
        for (const [node, path] of nodesEntries(rootView, {
          at: [],
          match: isElementNode,
        })) {
          if (rootView.key(node) === match.blockRef) {
            entry = [node, path];
            break;
          }
        }
      }
    }

    if (entry) {
      const startPath = entry[1];
      const parentPath = startPath.slice(0, -1);
      const startIndex = startPath.at(-1) ?? 0;
      const parentEntry =
        parentPath.length === 0
          ? null
          : nodesGet(rootView, parentPath, {
              match: isElementNode,
            });
      const siblings =
        parentEntry && isElementNode(parentEntry[0])
          ? parentEntry[0].children
          : childrenGet(rootView);

      for (let index = startIndex; index < siblings.length; index += 1) {
        const sibling = siblings[index];

        if (!isElementNode(sibling)) continue;

        const siblingPath = [...parentPath, index];

        appendBlockTexts(sibling, siblingPath);
      }
    }
  } else if (selectionAnchor) {
    const liveRange = selectionAnchor.resolve(rootView);

    if (!liveRange || rangeIsCollapsed(liveRange)) return null;

    const [clipStart, clipEnd] = rangeEdges(liveRange);
    const blocks = [...nodesBlocks(rootView, { at: liveRange })];

    for (const [node, path] of blocks) {
      appendBlockTexts(node, path, clipStart, clipEnd);
    }
  } else {
    const targets = resolveOrderedTargets(rootView) ?? [];

    for (const [node, path] of targets) {
      appendBlockTexts(node, path);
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

  const toPoint = (
    flatIndex: number,
    preferEnd: boolean
  ): Readonly<{ offset: number; path: Path }> | null => {
    for (const segment of segments) {
      const segEnd = segment.startInFlat + segment.text.length;

      if (preferEnd) {
        if (flatIndex >= segment.startInFlat && flatIndex <= segEnd) {
          return {
            offset: segment.baseOffset + (flatIndex - segment.startInFlat),
            path: segment.path,
          };
        }
      } else if (flatIndex >= segment.startInFlat && flatIndex < segEnd) {
        return {
          offset: segment.baseOffset + (flatIndex - segment.startInFlat),
          path: segment.path,
        };
      }
    }

    // If matchStart/matchEnd falls on a block newline separator, snap to adjacent segment
    if (preferEnd) {
      for (let index = segments.length - 1; index >= 0; index -= 1) {
        const segment = segments[index];

        if (!segment) continue;

        if (segment.startInFlat <= flatIndex) {
          return {
            offset: segment.baseOffset + segment.text.length,
            path: segment.path,
          };
        }
      }
    } else {
      for (const segment of segments) {
        if (segment.startInFlat >= flatIndex) {
          return {
            offset: segment.baseOffset,
            path: segment.path,
          };
        }
      }
    }

    return null;
  };

  const anchor = toPoint(matchStart, false);
  const focus = toPoint(matchEnd, true);

  if (!anchor || !focus) return null;

  const candidateRange: Range = { anchor, focus };

  return pinnedRoot !== undefined
    ? {
        anchor: { ...anchor, root: pinnedRoot },
        focus: { ...focus, root: pinnedRoot },
      }
    : candidateRange;
};
