import {
  blockOf,
  blocksIn,
  copySlice,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  isCollapsed,
  isElementNode,
  isTextNode,
  type NodeJSON,
  point,
  rangeOf,
  type Selection,
  selectionOf,
  span,
  type Span,
  textOf,
} from '../../core';
import {
  getParagraphType,
  hasNonWritableAt,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import type { AIVisibilityLens } from './aiPolicy.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  isInlineElement,
  isNodeSelection,
  isSpan,
  isVoidElement,
  normalizeRoot,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  pathNext,
  pathOfBlock,
  pathParent,
  selectionRootOf,
} from './aiTree.internal';

/**
 * Return `true` when the block at `path` is non-writable via a contributor
 * (such as `LockPlugin`) on itself, an ancestor, an owned root, or any
 * descendant, excluding static `editor.readOnly`.
 *
 * @internal
 */
export const isAIPathNonWritable = (
  editor: Editor,
  path: Path,
  root?: string
): boolean => {
  const effectiveRoot =
    normalizeRoot(root) ?? selectionRootOf(editor.selection);
  return hasNonWritableAt(editor, path, {
    includeReadOnly: false,
    ...(effectiveRoot ? { root: effectiveRoot } : {}),
  });
};

/**
 * Return `true` when the parent container or owning root of `path` is
 * non-writable (excluding `path` itself and its siblings/descendants), used
 * for sibling insertions beside a potentially self-locked anchor block.
 *
 * @internal
 */
export const isAIParentPathNonWritable = (
  editor: Editor,
  path: Path,
  root?: string
): boolean => {
  const effectiveRoot =
    normalizeRoot(root) ?? selectionRootOf(editor.selection);
  const parentPath = path.length > 0 ? pathParent(path) : [];

  return hasNonWritableAt(editor, parentPath, {
    includeDescendants: false,
    includeReadOnly: false,
    ...(effectiveRoot ? { root: effectiveRoot } : {}),
  });
};

/**
 * Result of resolving the active AI selection into target block entries.
 *
 * @internal
 */
export type AISelectedBlocksResult = Readonly<{
  entries: ReadonlyArray<readonly [ElementNode, Path]>;
  /**
   * `true` when a text selection starts or ends mid-container inside a
   * container that holds a non-writable block.
   */
  partialLockedContainer: boolean;
}>;

const pathCommon = (a: Path, b: Path): number[] => {
  const out: number[] = [];
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) break;
    out.push(a[i]);
  }
  return out;
};

/**
 * Resolve the active AI selection into sibling target block entries shared by
 * client target capture, request ref collection, and server edit serialization.
 *
 * @internal
 */
export const resolveAISelectedBlocks = (
  editor: Editor,
  explicitSelection?: Selection | Span | null
): AISelectedBlocksResult => {
  const rawSelection =
    explicitSelection === undefined ? selectionOf(editor) : explicitSelection;

  if (!rawSelection) {
    return { entries: [], partialLockedContainer: false };
  }

  if (!isSpan(rawSelection) && isNodeSelection(rawSelection)) {
    const entries: Array<readonly [ElementNode, Path]> = [];
    for (const key of rawSelection.keys) {
      const blk = elementOf(editor, key);
      if (!blk) continue;
      const path = pathOfBlock(editor, blk);
      if (path.length > 0) entries.push([blk.node, path]);
    }
    entries.sort(([, left], [, right]) => pathCompare(left, right));
    return { entries, partialLockedContainer: false };
  }

  const range = isSpan(rawSelection) ? rawSelection : rangeOf(rawSelection);

  if (!range) {
    return { entries: [], partialLockedContainer: false };
  }

  const { from, root, to } = ends(range);
  const startBlock = blockOf(editor, point(from, root));
  const endBlock = blockOf(editor, point(to, root));

  if (!startBlock || !endBlock) {
    return { entries: [], partialLockedContainer: false };
  }

  if (startBlock.key === endBlock.key) {
    const path = pathOfBlock(editor, startBlock);
    return {
      entries: path.length > 0 ? [[startBlock.node, path]] : [],
      partialLockedContainer: false,
    };
  }

  const startPath = pathOfBlock(editor, startBlock);
  const endPath = pathOfBlock(editor, endBlock);

  let containerPath = pathCommon(startPath, endPath);

  while (containerPath.length > 0) {
    const blk = blockAtPath(editor, containerPath, root);
    if (
      blk &&
      !isInlineElement(editor.state, blk.node) &&
      blk.node.children.every((child) => isElementNode(child))
    ) {
      break;
    }
    containerPath = pathParent(containerPath);
  }

  const depth = containerPath.length;
  const startIndex = startPath[depth];
  const endIndex = endPath[depth];

  if (startIndex === undefined || endIndex === undefined) {
    const lowest = blocksIn(editor, range)
      .map((blk) => [blk.node, pathOfBlock(editor, blk)] as const)
      .filter(([, p]) => p.length > 0);
    return { entries: lowest, partialLockedContainer: false };
  }

  const siblings: Array<readonly [ElementNode, Path]> = [];

  for (let index = startIndex; index <= endIndex; index += 1) {
    const path = [...containerPath, index];
    const blk = blockAtPath(editor, path, root);
    if (blk) siblings.push([blk.node, path]);
  }

  if (siblings.length === 0) {
    return { entries: [], partialLockedContainer: false };
  }

  let hasPartial = false;
  let partialLockedContainer = false;

  for (const [node, path] of siblings) {
    const isContainer =
      node.children.length > 0 &&
      node.children.every((child) => isElementNode(child));
    if (!isContainer) continue;
    const blk = blockAtPath(editor, path, root);
    if (!blk) continue;
    if (from <= blk.start && to >= blk.end) continue;

    hasPartial = true;
    if (isAIPathNonWritable(editor, path, root)) {
      partialLockedContainer = true;
    }
  }

  if (partialLockedContainer) {
    return { entries: siblings, partialLockedContainer: true };
  }

  if (hasPartial) {
    const rawBlocks = blocksIn(editor, range)
      .map((blk) => [blk.node, pathOfBlock(editor, blk)] as const)
      .filter(([, p]) => p.length > 0);
    const lowestOnly = rawBlocks.filter(
      ([, path]) =>
        !rawBlocks.some(
          ([, other]) =>
            other.length > path.length && pathIsAncestor(path, other)
        )
    );
    return { entries: lowestOnly, partialLockedContainer: false };
  }

  return { entries: siblings, partialLockedContainer: false };
};

/**
 * Return `true` when no block outside `entries` lies between the first and
 * last target in document order, so replacing `[start(first), end(last)]`
 * cannot overwrite unselected or hidden blocks in between.
 *
 * @internal
 */
export const areAIBlockTargetsContiguous = (
  editor: Editor,
  entries: ReadonlyArray<readonly [ElementNode, Path]>,
  root?: string
): boolean => {
  if (entries.length <= 1) return true;

  const first = entries[0];
  const last = entries.at(-1);

  if (!first || !last) return true;

  const normalizedRoot =
    normalizeRoot(root) ?? selectionRootOf(editor.selection);
  const firstBlk = blockAtPath(editor, first[1], normalizedRoot);
  const lastBlk = blockAtPath(editor, last[1], normalizedRoot);

  if (!firstBlk || !lastBlk) {
    return entries.every(([, path], index) => {
      if (index === 0) return true;
      const prev = entries[index - 1];
      return prev !== undefined && pathEquals(path, pathNext(prev[1]));
    });
  }

  const rawBetween = blocksIn(
    editor,
    span(firstBlk.start, lastBlk.end, normalizedRoot)
  )
    .map((blk) => pathOfBlock(editor, blk))
    .filter((p) => p.length > 0);

  for (const blockPath of rawBetween) {
    if (
      rawBetween.some(
        (other) =>
          other.length > blockPath.length && pathIsAncestor(blockPath, other)
      )
    ) {
      continue;
    }
    const covered = entries.some(
      ([, targetPath]) =>
        pathEquals(targetPath, blockPath) ||
        pathIsAncestor(targetPath, blockPath)
    );
    if (!covered) return false;
  }

  return true;
};

/**
 * Active expanded text selection that covers only a sub-range of one writable
 * text block, so inline AI edits serialize and replace only the selection.
 *
 * @internal
 */
export type AIPartialBlockSelection = Readonly<{
  block: ElementNode;
  blockPath: Path;
  range: Span;
  slicedBlock: ElementNode;
  trimmedRange: Span;
}>;

const unwrapSingleInlineBlock = (
  editor: Editor,
  nodes: readonly NodeJSON[],
  openStart: number,
  openEnd: number
): readonly NodeJSON[] | null => {
  if (nodes.length !== 1) return null;

  let current: NodeJSON = nodes[0];
  let remainingStart = openStart;
  let remainingEnd = openEnd;

  while (
    isElementNode(current) &&
    !isVoidElement(editor.state, current) &&
    !isInlineElement(editor.state, current)
  ) {
    if (
      current.children.every(
        (child) => isTextNode(child) || isInlineElement(editor.state, child)
      )
    ) {
      return current.children;
    }

    if (
      (remainingStart === 0 && remainingEnd === 0) ||
      current.children.length !== 1
    ) {
      return null;
    }

    current = current.children[0];
    remainingStart = Math.max(0, remainingStart - 1);
    remainingEnd = Math.max(0, remainingEnd - 1);
  }

  return null;
};

const trimSpanWhitespace = (editor: Editor, range: Span): Span => {
  const { from, root, to } = ends(range);
  const text = textOf(editor, span(from, to, root));
  const leading = /^\s*/.exec(text)?.[0].length ?? 0;
  if (leading === text.length) return span(from, to, root);
  const trailing = /\s*$/.exec(text)?.[0].length ?? 0;
  return span(from + leading, to - trailing, root);
};

/**
 * Return the partial intra-block selection when the active text range covers
 * strictly less than a single writable text block, or `null` for whole-block,
 * multi-block, node, collapsed, or non-writable selections.
 *
 * @internal
 */
export const resolvePartialBlockSelection = (
  editor: Editor,
  explicitSelection?: Selection | Span | null,
  lens?: AIVisibilityLens
): AIPartialBlockSelection | null => {
  const rawSelection =
    explicitSelection === undefined ? selectionOf(editor) : explicitSelection;

  if (
    !rawSelection ||
    (!isSpan(rawSelection) && isNodeSelection(rawSelection))
  ) {
    return null;
  }

  const range = isSpan(rawSelection) ? rawSelection : rangeOf(rawSelection);

  if (!range || isCollapsed(range)) return null;

  const resolved = resolveAISelectedBlocks(editor, rawSelection);

  if (resolved.partialLockedContainer || resolved.entries.length !== 1) {
    return null;
  }

  const target = resolved.entries[0];
  if (!target) return null;

  const [block, blockPath] = target;
  const { from, root, to } = ends(range);

  if (
    isVoidElement(editor.state, block) ||
    isLensPathPrunedContainer(editor, blockPath, root, lens) ||
    isAIPathNonWritable(editor, blockPath, root)
  ) {
    return null;
  }

  const isTextBearingBlock =
    block.children.length > 0 &&
    block.children.every(
      (child) => isTextNode(child) || isInlineElement(editor.state, child)
    );

  if (!isTextBearingBlock) return null;

  const blk = blockAtPath(editor, blockPath, root);
  if (!blk) return null;
  if (from < blk.start || to > blk.end) return null;
  if (from === blk.start && to === blk.end) return null;

  const normalizedRange = span(from, to, root);
  const trimmedRange = trimSpanWhitespace(editor, normalizedRange);
  const slice = copySlice(editor, trimmedRange);
  const fragment = slice.value.children;
  const inlineChildren =
    fragment.length > 0 &&
    fragment.every(
      (node) => isTextNode(node) || isInlineElement(editor.state, node)
    )
      ? fragment
      : unwrapSingleInlineBlock(
          editor,
          fragment,
          slice.openStart,
          slice.openEnd
        );

  if (!inlineChildren || inlineChildren.length === 0) return null;

  const paragraphType = getParagraphType(editor);

  return {
    block,
    blockPath,
    range: normalizedRange,
    slicedBlock: {
      children: [...inlineChildren],
      type: paragraphType,
    },
    trimmedRange,
  };
};
