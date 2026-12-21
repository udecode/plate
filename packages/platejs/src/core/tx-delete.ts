import {
  hasSameLeafMarks,
  cloneValue,
  pathCompare,
  pathEquals,
  pathIsAncestor,
} from './clone';
import { TABLE_BOUNDARY_TYPES, TABLE_CELL_TYPES } from './selected-cells';
import { normalizeRoot } from './step-validate';
import type { Transaction } from './tx';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const words = (s: string) => new Set(s.split(' '));
const DEFAULT_INLINE_TYPES =
  /*#__PURE__*/
  words('a comment date inline_equation link mention span');
const DEFAULT_VOID_TYPES =
  /*#__PURE__*/
  words('hr image img');
const NON_TEXT_CONTAINER_TYPES =
  /*#__PURE__*/
  words('ol ul');

export const INVALID_ROOT =
  /*#__PURE__*/
  Symbol('invalidRoot');

type SetCollapsedSelectionFn = (pt: Point, root?: string) => void;

const isObjRec = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function isRangeLike(value: unknown): value is {
  readonly anchor: Point;
  readonly focus: Point;
  readonly root?: string;
} {
  return isObjRec(value) && Boolean(value.anchor && value.focus);
}

export function isPointLike(value: unknown): value is Point {
  return (
    isObjRec(value) &&
    Array.isArray(value.path) &&
    typeof value.offset === 'number'
  );
}

export function isRangeExpanded(anchor: Point, focus: Point): boolean {
  return (
    pathCompare(anchor.path, focus.path) !== 0 || anchor.offset !== focus.offset
  );
}

export function orderRangePoints(
  anchor: Point,
  focus: Point
): readonly [Point, Point] {
  const cmp = pathCompare(anchor.path, focus.path);
  return cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset)
    ? [anchor, focus]
    : [focus, anchor];
}

export function commonPathLength(a: Path, b: Path): number {
  let len = 0;
  const min = Math.min(a.length, b.length);
  while (len < min && a[len] === b[len]) len += 1;
  return len;
}

/** Walks a child list from start or end and returns the first non-null result. */
export function findInListDir<T, R>(
  list: readonly T[],
  reverse: boolean,
  fn: (item: T, index: number) => R | null,
  from = 0,
  to = list.length
): R | null {
  const step = reverse ? -1 : 1;
  for (let i = reverse ? to - 1 : from; i >= from && i < to; i += step) {
    const res = fn(list[i], i);
    if (res !== null) return res;
  }
  return null;
}

/** Creates text-range and collapsed deletion helpers bound to a transaction handle. */
export function createTxDeleteHelpers(
  tx: Pick<
    Transaction,
    'deleteText' | 'insertNodes' | 'joinNodes' | 'removeNodes' | 'schema'
  >,
  setCollapsedSelection: SetCollapsedSelectionFn,
  getNode: (path: Path, root?: string) => Descendant | null,
  childrenAt: (path: Path, root?: string) => readonly Descendant[],
  findEdgeTextPoint: (
    path: Path,
    isLast: boolean,
    root?: string
  ) => Point | null,
  isDeferringCompositionMerge?: () => boolean
) {
  const activeSchema = tx.schema;
  const { deleteText, insertNodes, joinNodes, removeNodes } = tx;
  const removeNodeAt = (path: Path, root?: string): void => {
    removeNodes(path.slice(0, -1), path.at(-1) ?? 0, 1, root);
  };
  const clampOffset = (offset: number, leaf: TextNode): number =>
    Math.max(0, Math.min(offset, leaf.text.length));

  const findAdjacent = <T>(
    path: Path,
    reverse: boolean,
    root: string | undefined,
    visitText: (node: TextNode, path: Path) => T | 'stop' | null,
    visitElement: (
      node: ElementNode,
      path: Path
    ) => T | 'stop' | null | undefined,
    block?: Path
  ): T | null => {
    const edge = (node: Descendant, at: Path): T | 'stop' | null => {
      if (isTextNode(node)) return visitText(node, at);
      const hit = visitElement(node, at);
      if (hit !== undefined) return hit;
      return findInListDir(node.children, reverse, (child, i) =>
        edge(child, [...at, i])
      );
    };
    for (
      let depth = path.length - 1;
      depth >= (block?.length ?? 0);
      depth -= 1
    ) {
      const parent = path.slice(0, depth);
      let siblings: readonly Descendant[];
      if (block) {
        const node = getNode(parent, root);
        if (!isElementNode(node)) continue;
        siblings = node.children;
      } else siblings = childrenAt(parent, root);
      const index = path[depth];
      const hit = findInListDir(
        siblings,
        reverse,
        (node, i) => edge(node, [...parent, i]),
        reverse ? 0 : index + 1,
        reverse ? index : siblings.length
      );
      if (hit !== null) return hit === 'stop' ? null : hit;
    }
    return null;
  };

  const findAdjacentTextLeaf = (
    path: Path,
    reverse: boolean,
    root?: string,
    policy?: 'stopAtVoid' | ((node: ElementNode) => boolean)
  ) =>
    findAdjacent<readonly [TextNode, Path]>(
      path,
      reverse,
      root,
      (node, at) => [node, at],
      (node) => {
        if (policy === 'stopAtVoid') {
          if (isVoidElement(node)) return 'stop';
        } else if (policy?.(node)) return null;
        return undefined;
      }
    );

  const isVoidElement = (node: Descendant | null | undefined): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      (activeSchema.isVoid(node.type) ||
        (!activeSchema.nodes.has(node.type) &&
          DEFAULT_VOID_TYPES.has(node.type)))
    );

  const findEdgeNonVoidTextPoint = (
    node: Descendant | null,
    path: Path,
    isEnd: boolean
  ): Point | null => {
    if (!node) return null;
    if (isTextNode(node)) {
      return { offset: isEnd ? node.text.length : 0, path };
    }
    if (isVoidElement(node)) return null;
    return findInListDir(node.children, isEnd, (ch, i) =>
      findEdgeNonVoidTextPoint(ch, [...path, i], isEnd)
    );
  };

  const isInlineElementAt = (path: Path, root?: string): boolean => {
    if (path.length < 2) return false;
    const node = getNode(path, root);
    if (!isElementNode(node)) return false;
    const def = activeSchema.nodes.get(node.type);
    if (def?.inline !== undefined) return def.inline;
    if (activeSchema.isInline(node.type)) return true;
    if (isVoidElement(node)) return DEFAULT_INLINE_TYPES.has(node.type);
    const parent = getNode(path.slice(0, -1), root);
    return (
      (isElementNode(parent) && parent.children.some(isTextNode)) ||
      DEFAULT_INLINE_TYPES.has(node.type)
    );
  };

  const isInlineOrTextAt = (node: Descendant, path: Path, root?: string) =>
    isTextNode(node) || isInlineElementAt(path, root);

  const findTextBlockPath = (leafPath: Path, root?: string): Path => {
    let cur = leafPath.slice(0, -1);
    while (cur.length >= 2 && isInlineElementAt(cur, root)) {
      cur = cur.slice(0, -1);
    }
    return cur;
  };

  const hasVoidAncestor = (path: Path, root?: string): boolean => {
    for (let len = 1; len <= path.length; len += 1) {
      if (isVoidElement(getNode(path.slice(0, len), root))) return true;
    }
    return false;
  };

  const getChildCount = (path: Path, root?: string) =>
    childrenAt(path, root).length;

  const findTableBoundaryPath = (path: Path, root?: string): Path | null => {
    for (let len = path.length; len >= 1; len -= 1) {
      const p = path.slice(0, len);
      const n = getNode(p, root);
      if (isElementNode(n) && TABLE_BOUNDARY_TYPES.has(n.type)) return p;
    }
    return null;
  };

  const crossesTableBoundary = (pathA: Path, pathB: Path, root?: string) => {
    const a = findTableBoundaryPath(pathA, root);
    const b = findTableBoundaryPath(pathB, root);
    return a === null ? b !== null : b === null || !pathEquals(a, b);
  };

  const isEmptyText = (node: Descendant): boolean =>
    isTextNode(node) && node.text.length === 0;

  const isEmptyInlineElement = (node: Descendant | null): boolean =>
    isElementNode(node) &&
    !isVoidElement(node) &&
    node.children.every((ch) =>
      isTextNode(ch) ? ch.text.length === 0 : isEmptyInlineElement(ch)
    );

  const isEmptyNode = (node: Descendant): boolean =>
    isEmptyText(node) || isEmptyInlineElement(node);

  const pruneEmptyAncestors = (
    startPath: Path,
    stopLen: number,
    root?: string
  ): void => {
    let cur = startPath;
    while (cur.length > stopLen) {
      const node = getNode(cur, root);
      if (
        !isElementNode(node) ||
        node.children.length > 0 ||
        TABLE_BOUNDARY_TYPES.has(node.type)
      ) {
        break;
      }
      removeNodeAt(cur, root);
      cur = cur.slice(0, -1);
    }
  };

  const mergeAdjacentTextAt = (
    parentPath: Path,
    rightIdx: number,
    root?: string,
    removeEmptyRight = false,
    knownParent?: ElementNode
  ): number | undefined => {
    if (rightIdx <= 0) return undefined;
    const parent = knownParent ?? getNode(parentPath, root);
    if (!isElementNode(parent) || rightIdx >= parent.children.length) {
      return undefined;
    }
    const left = parent.children[rightIdx - 1];
    const right = parent.children[rightIdx];
    if (!isTextNode(left) || !isTextNode(right)) return undefined;
    const offset = left.text.length;
    if (isDeferringCompositionMerge?.()) return offset;
    if (removeEmptyRight && right.text.length === 0) {
      removeNodes(parentPath, rightIdx, 1, root);
    } else if (hasSameLeafMarks(left, right)) {
      joinNodes([...parentPath, rightIdx], root);
    }
    return offset;
  };

  const pruneLeadingEmptyInlineInSubtree = (
    containerPath: Path,
    root?: string
  ): void => {
    let curPath = containerPath;
    while (true) {
      const curNode = getNode(curPath, root);
      const first = isElementNode(curNode) ? curNode.children[0] : undefined;
      const firstPath = [...curPath, 0];
      if (
        !isElementNode(first) ||
        isVoidElement(first) ||
        !isInlineElementAt(firstPath, root)
      ) {
        break;
      }
      if (isEmptyInlineElement(first)) {
        removeNodeAt(firstPath, root);
        break;
      }
      curPath = firstPath;
    }
  };

  const subtreeHasTableBoundary = (node: Descendant): boolean =>
    isElementNode(node) &&
    (TABLE_BOUNDARY_TYPES.has(node.type) ||
      node.children.some(subtreeHasTableBoundary));

  const clearTableCell = (cellPath: Path, root?: string): void => {
    const cell = getNode(cellPath, root);
    if (!isElementNode(cell) || cell.children.length === 0) return;
    if (cell.children.length > 1) {
      removeNodes(cellPath, 1, cell.children.length - 1, root);
    }
    const firstPath = [...cellPath, 0];
    const first = getNode(firstPath, root);
    if (!first) return;
    if (isTextNode(first)) {
      if (first.text.length > 0) {
        deleteText(firstPath, 0, first.text.length, root);
      }
      return;
    }
    if (
      isVoidElement(first) ||
      TABLE_BOUNDARY_TYPES.has(first.type) ||
      NON_TEXT_CONTAINER_TYPES.has(first.type) ||
      !first.children.every((ch, i) =>
        isInlineOrTextAt(ch, [...firstPath, i], root)
      )
    ) {
      removeNodes(cellPath, 0, 1, root);
      insertNodes(
        cellPath,
        0,
        [{ children: [{ text: '' }], type: 'paragraph' }],
        root
      );
      return;
    }
    if (first.children.length === 1 && isEmptyText(first.children[0])) return;
    if (first.children.length > 0) {
      removeNodes(firstPath, 0, first.children.length, root);
    }
    insertNodes(firstPath, 0, [{ text: '' }], root);
  };

  const clearTableCellsInSubtree = (path: Path, root?: string): void => {
    const node = getNode(path, root);
    if (!isElementNode(node)) return;
    if (TABLE_CELL_TYPES.has(node.type)) {
      clearTableCell(path, root);
      return;
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      clearTableCellsInSubtree([...path, i], root);
    }
  };

  const resolveTextEndpoint = (pt: Point, root?: string): Point | null => {
    const node = getNode(pt.path, root);
    if (!node) return null;
    return isTextNode(node)
      ? { offset: clampOffset(pt.offset, node), path: pt.path }
      : findEdgeNonVoidTextPoint(node, pt.path, pt.offset !== 0);
  };

  /**
   * Removes `nodePath`, climbs and prunes emptied inline ancestors up to `blockPath`,
   * optionally merges adjacent matching text leaves, and places caret safely.
   */
  const removeAndSettleInline = (
    nodePath: Path,
    blockPath: Path | undefined,
    root: string | undefined,
    mergeText: boolean
  ): Point | null => {
    let curParent = nodePath.slice(0, -1);
    let curIdx = nodePath.at(-1) ?? 0;
    removeNodes(curParent, curIdx, 1, root);
    const stopDepth = blockPath?.length ?? curParent.length;
    while (curParent.length > stopDepth) {
      const parentNode = getNode(curParent, root);
      if (!isEmptyInlineElement(parentNode)) break;
      curIdx = curParent.at(-1) ?? 0;
      curParent = curParent.slice(0, -1);
      removeNodes(curParent, curIdx, 1, root);
    }

    const parent = getNode(curParent, root);
    if (!isElementNode(parent)) return null;

    if (mergeText) {
      const offset = mergeAdjacentTextAt(
        curParent,
        curIdx,
        root,
        false,
        parent
      );
      if (offset !== undefined) {
        return { offset, path: [...curParent, curIdx - 1] };
      }
    }

    for (const [ci, isEnd] of [
      [curIdx - 1, true],
      [curIdx, false],
    ] as const) {
      if (ci < 0 || ci >= parent.children.length) continue;
      const childPath = [...curParent, ci];
      const child = parent.children[ci];
      if (!blockPath) {
        const pt = findEdgeTextPoint(childPath, isEnd, root);
        if (pt) return pt;
      } else if (child && isInlineOrTextAt(child, childPath, root)) {
        const pt = findEdgeNonVoidTextPoint(child, childPath, isEnd);
        if (pt) return pt;
      }
    }

    const insertAt = Math.min(curIdx, parent.children.length);
    insertNodes(curParent, insertAt, [{ text: '' }], root);
    return { offset: 0, path: [...curParent, insertAt] };
  };

  const deleteExpandedTextRange = (
    rawAnchor: Point,
    rawFocus: Point,
    rawRoot?: string,
    unhangHanging = true
  ): Point | null => {
    const root = normalizeRoot(rawRoot);
    const anchor = resolveTextEndpoint(rawAnchor, root);
    const focus = resolveTextEndpoint(rawFocus, root);
    if (!anchor || !focus) return null;

    const [start, initialEnd] = orderRangePoints(anchor, focus);
    let end = initialEnd;
    if (hasVoidAncestor(start.path, root) || hasVoidAncestor(end.path, root)) {
      return null;
    }

    if (
      start.offset === 0 &&
      end.offset === 0 &&
      !pathEquals(start.path, end.path)
    ) {
      const initStartBlockPath = findTextBlockPath(start.path, root);
      const initEndBlockPath = findTextBlockPath(end.path, root);
      if (
        pathCompare(initStartBlockPath, initEndBlockPath) < 0 &&
        !pathIsAncestor(initStartBlockPath, initEndBlockPath) &&
        !crossesTableBoundary(initStartBlockPath, initEndBlockPath, root)
      ) {
        const startBlockNode = getNode(initStartBlockPath, root);
        const endBlockNode = getNode(initEndBlockPath, root);
        const startBlockFirst = findEdgeNonVoidTextPoint(
          startBlockNode,
          initStartBlockPath,
          false
        );
        const endBlockFirst = findEdgeNonVoidTextPoint(
          endBlockNode,
          initEndBlockPath,
          false
        );
        if (
          startBlockFirst &&
          pathEquals(start.path, startBlockFirst.path) &&
          endBlockFirst &&
          pathEquals(end.path, endBlockFirst.path)
        ) {
          if (unhangHanging) {
            const prevAdj = findAdjacentTextLeaf(end.path, true, root);
            if (
              prevAdj &&
              !hasVoidAncestor(prevAdj[1], root) &&
              pathCompare(start.path, prevAdj[1]) <= 0 &&
              !crossesTableBoundary(
                initStartBlockPath,
                findTextBlockPath(prevAdj[1], root),
                root
              )
            ) {
              end = { offset: prevAdj[0].text.length, path: prevAdj[1] };
            }
          } else if (
            initStartBlockPath.length === initEndBlockPath.length &&
            pathEquals(
              initStartBlockPath.slice(0, -1),
              initEndBlockPath.slice(0, -1)
            )
          ) {
            const commonAncestor = initStartBlockPath.slice(0, -1);
            const sChild = initStartBlockPath.at(-1);
            const eChild = initEndBlockPath.at(-1);
            if (
              sChild !== undefined &&
              eChild !== undefined &&
              eChild > sChild
            ) {
              const beforeCount = getChildCount(commonAncestor, root);
              removeNodes(commonAncestor, sChild, eChild - sChild, root);
              const afterCount = getChildCount(commonAncestor, root);
              const removedCount = Math.max(0, beforeCount - afterCount);
              const landingIdx = Math.max(0, eChild - removedCount);
              const landingBlockPath = [...commonAncestor, landingIdx];
              const landing = findEdgeNonVoidTextPoint(
                getNode(landingBlockPath, root),
                landingBlockPath,
                false
              );
              return { offset: 0, path: landing?.path ?? start.path };
            }
          }
        }
      }
    }

    if (pathEquals(start.path, end.path)) {
      if (end.offset > start.offset) {
        deleteText(start.path, start.offset, end.offset - start.offset, root);
        const afterLeaf = getNode(start.path, root);
        const parentPath = start.path.slice(0, -1);
        const leafIdx = start.path.at(-1) ?? 0;
        const parent = parentPath.length > 0 ? getNode(parentPath, root) : null;
        if (
          isTextNode(afterLeaf) &&
          afterLeaf.text.length === 0 &&
          isElementNode(parent) &&
          parent.children.length > 1
        ) {
          const prev = leafIdx > 0 ? parent.children[leafIdx - 1] : undefined;
          const next =
            leafIdx + 1 < parent.children.length
              ? parent.children[leafIdx + 1]
              : undefined;
          const prevIsInline =
            prev !== undefined &&
            isInlineElementAt([...parentPath, leafIdx - 1], root);
          const nextIsInline =
            next !== undefined &&
            isInlineElementAt([...parentPath, leafIdx + 1], root);
          const isSpacer =
            (prevIsInline && !isTextNode(next)) ||
            (nextIsInline && !isTextNode(prev));
          if (!isSpacer) {
            removeNodes(parentPath, leafIdx, 1, root);
            mergeAdjacentTextAt(parentPath, leafIdx, root);
            if (leafIdx > 0) {
              const prevPath = [...parentPath, leafIdx - 1];
              const prevNow = getNode(prevPath, root);
              if (isTextNode(prevNow)) {
                return {
                  offset: isTextNode(prev)
                    ? prev.text.length
                    : prevNow.text.length,
                  path: prevPath,
                };
              }
              const edge = findEdgeNonVoidTextPoint(prevNow, prevPath, true);
              if (edge) return edge;
            }
            const edge = findEdgeNonVoidTextPoint(
              getNode(start.path, root),
              start.path,
              false
            );
            if (edge) return edge;
          }
        }
      }
      return start;
    }

    const commonLen = commonPathLength(start.path, end.path);
    if (commonLen >= start.path.length || commonLen >= end.path.length) {
      return start;
    }

    const startBlockPath = findTextBlockPath(start.path, root);
    const endBlockPath = findTextBlockPath(end.path, root);
    const sameBlock = pathEquals(startBlockPath, endBlockPath);
    const crossesTable =
      !sameBlock && crossesTableBoundary(startBlockPath, endBlockPath, root);
    const commonAncestor = start.path.slice(0, commonLen);
    const sChild = start.path[commonLen];
    const eChild = end.path[commonLen];

    const removeOrClearRange = (
      parentPath: Path,
      from: number,
      to: number,
      forceClearTable = false
    ): void => {
      if (to <= from) return;
      if (!crossesTable) {
        removeNodes(parentPath, from, to - from, root);
        return;
      }
      const parentInTable = findTableBoundaryPath(parentPath, root) !== null;
      for (let idx = to - 1; idx >= from; idx -= 1) {
        const sibPath = [...parentPath, idx];
        const sibNode = getNode(sibPath, root);
        if (
          forceClearTable ||
          (parentInTable && sibNode && subtreeHasTableBoundary(sibNode))
        ) {
          clearTableCellsInSubtree(sibPath, root);
        } else {
          removeNodes(parentPath, idx, 1, root);
        }
      }
    };

    const pruneEmptyStartInline = (): Point => {
      const candidate = start.path.slice(0, -1);
      if (
        candidate.length > startBlockPath.length &&
        isEmptyInlineElement(getNode(candidate, root))
      ) {
        return (
          removeAndSettleInline(candidate, startBlockPath, root, sameBlock) ??
          start
        );
      }
      return start;
    };

    const trimEndpoint = ({ path, offset }: Point, fromStart: boolean) => {
      const leaf = getNode(path, root);
      if (isTextNode(leaf)) {
        const length = fromStart
          ? leaf.text.length - offset
          : Math.min(offset, leaf.text.length);
        if (length > 0) deleteText(path, fromStart ? offset : 0, length, root);
      }
      for (let depth = path.length - 1; depth > commonLen; depth -= 1) {
        const parent = path.slice(0, depth);
        if (fromStart) {
          removeOrClearRange(
            parent,
            path[depth] + 1,
            getChildCount(parent, root)
          );
        } else removeOrClearRange(parent, 0, path[depth]);
      }
    };

    trimEndpoint(end, false);
    removeOrClearRange(
      commonAncestor,
      sChild + 1,
      eChild,
      crossesTable && findTableBoundaryPath(commonAncestor, root) !== null
    );

    trimEndpoint(start, true);

    if (crossesTable) return pruneEmptyStartInline();

    if (sameBlock) {
      const rightPath = [...commonAncestor, sChild + 1];
      const rightNode = getNode(rightPath, root);
      if (rightNode) {
        if (isElementNode(rightNode)) {
          pruneLeadingEmptyInlineInSubtree(rightPath, root);
        }
        const rightAfter = getNode(rightPath, root);
        if (rightAfter && isEmptyNode(rightAfter)) {
          removeNodes(commonAncestor, sChild + 1, 1, root);
        }
      }

      const result = pruneEmptyStartInline();
      mergeAdjacentTextAt(
        result.path.slice(0, -1),
        (result.path.at(-1) ?? 0) + 1,
        root,
        true
      );
      return result;
    }

    const commonCountBeforePrune = getChildCount(commonAncestor, root);
    const result = pruneEmptyStartInline();
    const endSlotInCommon =
      sChild +
      1 -
      (commonCountBeforePrune - getChildCount(commonAncestor, root));

    const survivingEndBlockPath: Path = [
      ...commonAncestor,
      endSlotInCommon,
      ...new Array<number>(
        Math.max(0, endBlockPath.length - commonLen - 1)
      ).fill(0),
    ];
    pruneLeadingEmptyInlineInSubtree(survivingEndBlockPath, root);

    const startBlock = getNode(startBlockPath, root);
    const endBlockAfter = getNode(survivingEndBlockPath, root);
    if (
      isElementNode(startBlock) &&
      isElementNode(endBlockAfter) &&
      !activeSchema.nodes.get(startBlock.type)?.isolating &&
      !activeSchema.nodes.get(endBlockAfter.type)?.isolating &&
      !hasVoidAncestor(startBlockPath, root) &&
      !hasVoidAncestor(survivingEndBlockPath, root) &&
      activeSchema.canPlace(endBlockAfter.children, {
        parentType: startBlock.type,
      })
    ) {
      const startPlain = activeSchema.nodes.get(startBlock.type)?.slice
        ?.plainText;
      const endPlain = activeSchema.nodes.get(endBlockAfter.type)?.slice
        ?.plainText;
      if (
        endPlain &&
        !startPlain &&
        startBlockPath.length === commonLen + 1 &&
        survivingEndBlockPath.length === commonLen + 1 &&
        isEmptyNode(startBlock)
      ) {
        removeNodeAt(startBlockPath, root);
        return { ...result, path: [...startBlockPath, 0], offset: 0 };
      }
      const endInlineChildren =
        startPlain && !endPlain
          ? endBlockAfter.children.map((child) =>
              isTextNode(child)
                ? {
                    text: child.text,
                    ...(child.authored ? { authored: child.authored } : {}),
                  }
                : cloneValue(child)
            )
          : cloneValue(endBlockAfter.children);
      const isTrivialEmptyEnd =
        endInlineChildren.length === 0 ||
        (endInlineChildren.length === 1 &&
          isEmptyText(endInlineChildren[0]) &&
          Object.keys(endInlineChildren[0]).length === 1);
      const insertIdx = pathIsAncestor(startBlockPath, survivingEndBlockPath)
        ? Math.min(
            startBlock.children.length,
            (result.path[startBlockPath.length] ?? 0) + 1
          )
        : startBlock.children.length;

      // Remove end block before inserting into start block so nested-list ancestors never shift insertIdx.
      removeNodeAt(survivingEndBlockPath, root);
      pruneEmptyAncestors(survivingEndBlockPath.slice(0, -1), commonLen, root);

      if (!isTrivialEmptyEnd) {
        const safeInsertIdx = Math.min(
          insertIdx,
          getChildCount(startBlockPath, root)
        );
        insertNodes(startBlockPath, safeInsertIdx, endInlineChildren, root);
        mergeAdjacentTextAt(startBlockPath, safeInsertIdx, root);
      }
    }

    const finalNode = getNode(result.path, root);
    if (!isTextNode(finalNode)) {
      const blockNow = getNode(startBlockPath, root);
      const fallback = isElementNode(blockNow)
        ? findEdgeNonVoidTextPoint(blockNow, startBlockPath, false)
        : null;
      if (fallback) return fallback;
    }
    return result;
  };

  const deleteCollapsedInDirection = (
    anchorPt: Point,
    leaf: TextNode,
    isBackward: boolean,
    distance: number,
    unit: string,
    targetRoot: string | undefined,
    updateSelection: boolean
  ): void => {
    const avail = isBackward
      ? anchorPt.offset
      : leaf.text.length - anchorPt.offset;

    if (avail > 0) {
      let delLen = Math.min(distance, avail);
      if (unit === 'block' || unit === 'line') {
        delLen = avail;
      } else if (unit === 'word') {
        let cursor = anchorPt.offset;
        const step = isBackward ? -1 : 1;
        const inBounds = () =>
          isBackward ? cursor > 0 : cursor < leaf.text.length;
        const charAt = () => leaf.text[isBackward ? cursor - 1 : cursor];
        for (let d = 0; d < distance && inBounds(); d += 1) {
          while (inBounds() && /\s/.test(charAt())) cursor += step;
          while (inBounds() && !/\s/.test(charAt())) cursor += step;
        }
        delLen = Math.max(1, Math.abs(cursor - anchorPt.offset));
      }
      const delStart = isBackward ? anchorPt.offset - delLen : anchorPt.offset;
      deleteText(anchorPt.path, delStart, delLen, targetRoot);
      if (isBackward && updateSelection) {
        setCollapsedSelection(
          { offset: delStart, path: anchorPt.path },
          targetRoot
        );
      }
      return;
    }

    const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
    const hit = findAdjacent<Path>(
      anchorPt.path,
      isBackward,
      targetRoot,
      (node) => (node.text.length > 0 ? 'stop' : null),
      (node, path) => {
        if (!isInlineElementAt(path, targetRoot)) return 'stop';
        return isVoidElement(node) ? path : undefined;
      },
      curBlockPath
    );
    if (hit) {
      const next = removeAndSettleInline(hit, curBlockPath, targetRoot, true);
      if (updateSelection && next) setCollapsedSelection(next, targetRoot);
      return;
    }

    const adj = findAdjacentTextLeaf(
      anchorPt.path,
      isBackward,
      targetRoot,
      'stopAtVoid'
    );
    if (!adj) return;
    const [adjLeaf, adjPath] = adj;

    const adjBlockPath = findTextBlockPath(adjPath, targetRoot);
    const sameBlock = pathEquals(curBlockPath, adjBlockPath);
    if (
      !sameBlock &&
      ([curBlockPath, adjBlockPath].some((path) => {
        const node = getNode(path, targetRoot);
        return (
          isElementNode(node) && activeSchema.nodes.get(node.type)?.isolating
        );
      }) ||
        crossesTableBoundary(curBlockPath, adjBlockPath, targetRoot))
    ) {
      return;
    }

    const adjLen = adjLeaf.text.length;
    const count = sameBlock ? Math.min(distance, adjLen) : 0;
    const adjPt: Point = {
      offset: isBackward ? adjLen - count : count,
      path: adjPath,
    };
    const nextPt = deleteExpandedTextRange(anchorPt, adjPt, targetRoot, false);
    if (updateSelection && nextPt) setCollapsedSelection(nextPt, targetRoot);
  };

  const deleteAtPoint = (
    targetPt: Point,
    targetRoot: string | undefined,
    updateSelection: boolean,
    opts?: Record<string, unknown>
  ): void => {
    const rawDist = opts?.distance;
    const distance =
      typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 1
        ? Math.floor(rawDist)
        : 1;
    const leaf = getNode(targetPt.path, targetRoot);
    if (!leaf) return;
    if (!isTextNode(leaf) || hasVoidAncestor(targetPt.path, targetRoot)) {
      for (let depth = targetPt.path.length; depth >= 1; depth -= 1) {
        const path = targetPt.path.slice(0, depth);
        const node =
          depth === targetPt.path.length ? leaf : getNode(path, targetRoot);
        if (
          isElementNode(node) &&
          activeSchema.isInline(node.type) &&
          activeSchema.isVoid(node.type)
        ) {
          const next = removeAndSettleInline(
            path,
            findTextBlockPath(path, targetRoot),
            targetRoot,
            true
          );
          if (updateSelection && next) setCollapsedSelection(next, targetRoot);
          break;
        }
      }
      return;
    }
    deleteCollapsedInDirection(
      { offset: clampOffset(targetPt.offset, leaf), path: targetPt.path },
      leaf,
      opts?.reverse !== false,
      distance,
      typeof opts?.unit === 'string' ? opts.unit : 'character',
      targetRoot,
      updateSelection
    );
  };

  return {
    deleteExpandedTextRange,
    deleteAtPoint,
    findAdjacentTextLeaf,
    hasVoidAncestor,
    removeAndSettleInline,
  };
}
