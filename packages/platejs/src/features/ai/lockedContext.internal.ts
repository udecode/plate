import {
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  type Path,
  PathApi,
  PointApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from '../../core';
import {
  getParagraphType,
  hasNonWritableAt,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';

/**
 * Return `true` when the block at `path` is non-writable via a contributor
 * (such as `BaseLockPlugin`) on itself, an ancestor, an owned root, or any
 * descendant, excluding static `schema.isReadOnly` atoms.
 *
 * @internal
 */
export const isAIPathNonWritable = (editor: Editor, path: Path): boolean => {
  const root = editor.read.view.root();

  return hasNonWritableAt(
    editor,
    SelectionApi.nodes([path], { mode: 'block', ...(root ? { root } : {}) }),
    { includeReadOnly: false }
  );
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
  path: Path
): boolean => {
  const root = editor.read.view.root();
  const parentPath = path.length > 0 ? PathApi.parent(path) : [];

  return hasNonWritableAt(editor, parentPath, {
    includeDescendants: false,
    includeReadOnly: false,
    ...(root ? { root } : {}),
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

const isElementAt = (
  editor: Editor,
  path: Path
): readonly [ElementNode, Path] | null => {
  const entry = editor.read.nodes.get(path, { match: ElementApi.isElement });

  return entry && ElementApi.isElement(entry[0]) ? [entry[0], entry[1]] : null;
};

const isContainerFullyCoveredByRange = (
  editor: Editor,
  containerPath: Path,
  startPath: Path,
  endPath: Path
): boolean => {
  const firstLeaf = editor.read.points.start(containerPath);
  const lastLeaf = editor.read.points.end(containerPath);

  if (!firstLeaf || !lastLeaf) return true;

  const startsAtOrBeforeFirst = PathApi.compare(startPath, firstLeaf.path) <= 0;
  const endsAtOrAfterLast = PathApi.compare(endPath, lastLeaf.path) >= 0;

  return startsAtOrBeforeFirst && endsAtOrAfterLast;
};

/**
 * Resolve the active AI selection into sibling target block entries shared by
 * client target capture, request ref collection, and server edit serialization.
 *
 * @internal
 */
export const resolveAISelectedBlocks = (
  editor: Editor,
  explicitSelection?: ReturnType<Editor['read']['selection']>
): AISelectedBlocksResult => {
  const selectedNodes =
    explicitSelection === undefined ? editor.read.selection.nodes() : [];

  if (selectedNodes.length > 0) {
    const entries: Array<readonly [ElementNode, Path]> = [];

    for (const [node, path] of selectedNodes) {
      if (ElementApi.isElement(node)) {
        entries.push([node, path]);
      }
    }
    entries.sort(([, left], [, right]) => PathApi.compare(left, right));

    return { entries, partialLockedContainer: false };
  }

  const selection =
    explicitSelection === undefined
      ? editor.read.selection()
      : explicitSelection;

  if (!selection) {
    return { entries: [], partialLockedContainer: false };
  }

  const [start, end] = RangeApi.edges(selection);

  if (PathApi.equals(start.path, end.path)) {
    const block = editor.read.nodes.block({ at: start });

    return {
      entries: block ? [block] : [],
      partialLockedContainer: false,
    };
  }

  let containerPath = PathApi.common(start.path, end.path);

  while (containerPath.length > 0) {
    const entry = editor.read.nodes.get(containerPath);

    if (
      entry &&
      ElementApi.isElement(entry[0]) &&
      !editor.read.schema.isInline(entry[0]) &&
      entry[0].children.every((child) => ElementApi.isElement(child))
    ) {
      break;
    }

    containerPath = PathApi.parent(containerPath);
  }

  const depth = containerPath.length;
  const startIndex = start.path[depth];
  const endIndex = end.path[depth];

  if (startIndex === undefined || endIndex === undefined) {
    const lowest = [
      ...editor.read.nodes.blocks({ at: selection, mode: 'lowest' }),
    ];

    return { entries: lowest, partialLockedContainer: false };
  }

  const siblings: Array<readonly [ElementNode, Path]> = [];

  for (let index = startIndex; index <= endIndex; index += 1) {
    const path = [...containerPath, index];
    const entry = isElementAt(editor, path);

    if (entry) siblings.push(entry);
  }

  if (siblings.length === 0) {
    return { entries: [], partialLockedContainer: false };
  }

  let hasPartial = false;
  let partialLockedContainer = false;

  for (const [node, path] of siblings) {
    const isContainer =
      node.children.length > 0 &&
      node.children.every((child) => ElementApi.isElement(child));

    if (!isContainer) continue;
    if (isContainerFullyCoveredByRange(editor, path, start.path, end.path)) {
      continue;
    }

    hasPartial = true;
    if (isAIPathNonWritable(editor, path)) {
      partialLockedContainer = true;
    }
  }

  if (partialLockedContainer) {
    return { entries: siblings, partialLockedContainer: true };
  }

  if (hasPartial) {
    const rawBlocks = [
      ...editor.read.nodes.blocks({ at: selection, mode: 'lowest' }),
    ];
    const lowestOnly = rawBlocks.filter(
      ([, path]) =>
        !rawBlocks.some(
          ([, other]) =>
            other.length > path.length && PathApi.isAncestor(path, other)
        )
    );
    return {
      entries: lowestOnly,
      partialLockedContainer: false,
    };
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
  entries: ReadonlyArray<readonly [ElementNode, Path]>
): boolean => {
  if (entries.length <= 1) return true;

  const first = entries[0];
  const last = entries.at(-1);

  if (!first || !last) return true;

  const startPoint = editor.read.points.start(first[1]);
  const endPoint = editor.read.points.end(last[1]);

  if (!startPoint || !endPoint) {
    return entries.every(([, path], index) => {
      if (index === 0) return true;

      const prev = entries[index - 1];

      return prev !== undefined && PathApi.equals(path, PathApi.next(prev[1]));
    });
  }

  const rawBetween = [
    ...editor.read.nodes.blocks({
      at: { anchor: startPoint, focus: endPoint },
      mode: 'lowest',
    }),
  ];
  for (const [, blockPath] of rawBetween) {
    if (
      rawBetween.some(
        ([, other]) =>
          other.length > blockPath.length &&
          PathApi.isAncestor(blockPath, other)
      )
    ) {
      continue;
    }
    const covered = entries.some(
      ([, targetPath]) =>
        PathApi.equals(targetPath, blockPath) ||
        PathApi.isAncestor(targetPath, blockPath)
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
  range: Range;
  slicedBlock: ElementNode;
  trimmedRange: Range;
}>;

const unwrapSingleInlineBlock = (
  editor: Editor,
  nodes: readonly Descendant[],
  openStart: number,
  openEnd: number
): readonly Descendant[] | null => {
  if (nodes.length !== 1) return null;

  let current: Descendant = nodes[0];
  let remainingStart = openStart;
  let remainingEnd = openEnd;

  while (
    ElementApi.isElement(current) &&
    !editor.read.schema.isVoid(current) &&
    !editor.read.schema.isInline(current)
  ) {
    if (
      current.children.every(
        (child) => TextApi.isText(child) || editor.read.schema.isInline(child)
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

const trimRangeWhitespace = (editor: Editor, range: Range): Range => {
  const [start, end] = RangeApi.edges(range);
  const startEntry = editor.read.nodes.get(start.path, {
    match: TextApi.isText,
  });
  const endEntry = PathApi.equals(start.path, end.path)
    ? startEntry
    : editor.read.nodes.get(end.path, { match: TextApi.isText });

  if (
    !startEntry ||
    !endEntry ||
    !TextApi.isText(startEntry[0]) ||
    !TextApi.isText(endEntry[0])
  ) {
    return { anchor: start, focus: end };
  }

  if (PathApi.equals(start.path, end.path)) {
    const from = Math.min(start.offset, startEntry[0].text.length);
    const to = Math.min(end.offset, startEntry[0].text.length);
    const slice = startEntry[0].text.slice(from, to);
    const leading = /^\s*/.exec(slice)?.[0].length ?? 0;

    if (leading === slice.length) return { anchor: start, focus: end };

    const trailing = /\s*$/.exec(slice)?.[0].length ?? 0;

    return {
      anchor: { ...start, offset: from + leading },
      focus: { ...end, offset: to - trailing },
    };
  }

  const startFrom = Math.min(start.offset, startEntry[0].text.length);
  const startLeading =
    /^\s*/.exec(startEntry[0].text.slice(startFrom))?.[0].length ?? 0;
  const endTo = Math.min(end.offset, endEntry[0].text.length);
  const endTrailing =
    /\s*$/.exec(endEntry[0].text.slice(0, endTo))?.[0].length ?? 0;

  return {
    anchor: { ...start, offset: startFrom + startLeading },
    focus: { ...end, offset: endTo - endTrailing },
  };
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
  explicitSelection?: ReturnType<Editor['read']['selection']>
): AIPartialBlockSelection | null => {
  if (
    explicitSelection === undefined &&
    editor.read.selection.nodes().length > 0
  ) {
    return null;
  }

  const selection =
    explicitSelection === undefined
      ? editor.read.selection()
      : explicitSelection;

  if (!selection || !RangeApi.isExpanded(selection)) return null;

  const resolved = resolveAISelectedBlocks(editor, explicitSelection);

  if (resolved.partialLockedContainer || resolved.entries.length !== 1) {
    return null;
  }

  const target = resolved.entries[0];

  if (!target) return null;

  const [block, blockPath] = target;
  const root = editor.read.view.root();

  if (
    editor.read.schema.isVoid(block) ||
    isLensPathPrunedContainer(editor, blockPath, root) ||
    isAIPathNonWritable(editor, blockPath)
  ) {
    return null;
  }

  const isTextBearingBlock =
    block.children.length > 0 &&
    block.children.every(
      (child) => TextApi.isText(child) || editor.read.schema.isInline(child)
    );

  if (!isTextBearingBlock) return null;

  const [start, end] = RangeApi.edges(selection);

  if (
    !PathApi.isAncestor(blockPath, start.path) ||
    !PathApi.isAncestor(blockPath, end.path)
  ) {
    return null;
  }

  const blockStart = editor.read.points.start(blockPath);
  const blockEnd = editor.read.points.end(blockPath);

  if (
    blockStart &&
    blockEnd &&
    PointApi.equals(start, blockStart) &&
    PointApi.equals(end, blockEnd)
  ) {
    return null;
  }

  const range: Range = { anchor: start, focus: end };
  const trimmedRange = trimRangeWhitespace(editor, range);
  const fragment = editor.read.fragment({
    ...trimmedRange,
    kind: 'text',
  });
  const inlineChildren =
    fragment.length > 0 &&
    fragment.every(
      (node) => TextApi.isText(node) || editor.read.schema.isInline(node)
    )
      ? fragment
      : unwrapSingleInlineBlock(editor, fragment, 1, 1);

  if (!inlineChildren || inlineChildren.length === 0) return null;

  const paragraphType = getParagraphType(editor);

  return {
    block,
    blockPath,
    range,
    slicedBlock: {
      children: [...inlineChildren],
      type: paragraphType,
    },
    trimmedRange,
  };
};
