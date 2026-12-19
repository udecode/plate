import { cloneValue, pathCompare, pathEquals, pathIsAncestor } from './clone';
import { normalizeRoot } from './step-validate';
import type { Transaction } from './transaction';
import type { Descendant, Path, Point, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const words = (s: string) => new Set(s.split(' '));
const DEFAULT_INLINE_TYPES = words(
  'a comment date inline_equation link mention span'
);
const DEFAULT_VOID_TYPES = words('hr image img');
const TABLE_CELL_TYPES = words(
  'table-cell table-header tableCell tableHeader td th'
);
const TABLE_BOUNDARY_TYPES = new Set([
  ...'table table-row tableRow tr'.split(' '),
  ...TABLE_CELL_TYPES,
]);
const NON_TEXT_CONTAINER_TYPES = words('ol ul');
const EMPTY_DESCENDANTS: readonly Descendant[] = [];

export const INVALID_ROOT = Symbol('invalidRoot');

type ResolveRangeRootFn = (
  range: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  },
  explicitRoot?: string
) => string | undefined | typeof INVALID_ROOT;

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

function commonPathLength(a: Path, b: Path): number {
  let len = 0;
  const min = Math.min(a.length, b.length);
  while (len < min && a[len] === b[len]) len += 1;
  return len;
}

/** Returns true when two text leaves have identical non-undefined mark entries. */
export function hasSameLeafMarks(a: Descendant, b: Descendant): boolean {
  if (!isTextNode(a) || !isTextNode(b)) return false;
  let aCount = 0;
  for (const k of Object.keys(a)) {
    if (k === 'text' || a[k] === undefined) continue;
    aCount += 1;
    if (!Object.hasOwn(b, k) || !Object.is(a[k], b[k])) return false;
  }
  for (const k of Object.keys(b)) {
    if (k !== 'text' && b[k] !== undefined) aCount -= 1;
  }
  return aCount === 0;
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
  tx: Transaction,
  resolveRangeRoot: ResolveRangeRootFn,
  setCollapsedSelection: SetCollapsedSelectionFn
) {
  const activeSchema = tx.schema;
  const { deleteText, insertNodes, joinNodes, removeNodes } = tx;
  const getNode = (path: Path, root?: string): Descendant | null =>
    tx.nodes.get(path, root)?.[0] ?? null;
  const removeNodeAt = (path: Path, root?: string): void => {
    removeNodes(path.slice(0, -1), path.at(-1) ?? 0, 1, root);
  };
  const clampOffset = (offset: number, leaf: TextNode): number =>
    Math.max(0, Math.min(offset, leaf.text.length));

  const findAdjacentTextLeaf = (
    path: Path,
    isPrev: boolean,
    root?: string
  ): readonly [leaf: TextNode, path: Path] | null => {
    const normRoot = normalizeRoot(root);
    let prevFound: readonly [TextNode, Path] | null = null;
    let returnNext = false;
    for (const [n, p] of tx.nodes.entries(
      normRoot !== undefined ? { root: normRoot } : undefined
    )) {
      if (!isTextNode(n)) continue;
      if (returnNext) return [n, p];
      if (pathEquals(p, path)) {
        if (isPrev) return prevFound;
        returnNext = true;
      } else {
        prevFound = [n, p];
      }
    }
    return null;
  };

  const isVoidElement = (node: Descendant | null | undefined): boolean =>
    Boolean(
      node &&
      isElementNode(node) &&
      (activeSchema.isVoid(node.type) || DEFAULT_VOID_TYPES.has(node.type))
    );

  const findEdgeNonVoidTextPoint = (
    node: Descendant,
    path: Path,
    isEnd: boolean
  ): Point | null => {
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
    if (!node || !isElementNode(node)) return false;
    const def = activeSchema.nodes.get(node.type);
    if (def?.inline !== undefined) return def.inline;
    if (activeSchema.isInline(node.type)) return true;
    if (isVoidElement(node)) return DEFAULT_INLINE_TYPES.has(node.type);
    const parent = getNode(path.slice(0, -1), root);
    return (
      (parent !== null &&
        isElementNode(parent) &&
        parent.children.some(isTextNode)) ||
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

  const getChildCount = (parentPath: Path, root?: string): number => {
    if (parentPath.length === 0) return tx.children(root).length;
    const node = getNode(parentPath, root);
    return node && isElementNode(node) ? node.children.length : 0;
  };

  const findVoidInSubtree = (
    node: Descendant | null,
    path: Path,
    preferLast: boolean
  ): Path | null => {
    if (!node || !isElementNode(node)) return null;
    if (isVoidElement(node)) return path;
    return findInListDir(node.children, preferLast, (ch, i) =>
      findVoidInSubtree(ch, [...path, i], preferLast)
    );
  };

  const scanRangeForVoid = (
    parentPath: Path,
    from: number,
    to: number,
    root: string | undefined,
    preferLast: boolean
  ): Path | null => {
    const parent = parentPath.length > 0 ? getNode(parentPath, root) : null;
    const list =
      parentPath.length === 0
        ? tx.children(root)
        : parent && isElementNode(parent)
          ? parent.children
          : EMPTY_DESCENDANTS;
    return findInListDir(
      list,
      preferLast,
      (ch, idx) => findVoidInSubtree(ch, [...parentPath, idx], preferLast),
      from,
      Math.min(to, list.length)
    );
  };

  const findVoidBetweenPath = (
    pathA: Path,
    pathB: Path,
    root?: string,
    preferLast = false
  ): Path | null => {
    const cmp = pathCompare(pathA, pathB);
    if (cmp === 0) return null;
    const [lo, hi] = cmp < 0 ? [pathA, pathB] : [pathB, pathA];
    const commonLen = commonPathLength(lo, hi);
    if (commonLen >= lo.length || commonLen >= hi.length) return null;
    const checkSide = (side: Path, isLo: boolean): Path | null => {
      const asc = isLo ? preferLast : !preferLast;
      for (
        let d = asc ? commonLen + 1 : side.length - 1;
        d > commonLen && d < side.length;
        d += asc ? 1 : -1
      ) {
        const parent = side.slice(0, d);
        const found = scanRangeForVoid(
          parent,
          isLo ? side[d] + 1 : 0,
          isLo ? getChildCount(parent, root) : side[d],
          root,
          preferLast
        );
        if (found) return found;
      }
      return null;
    };
    const checkMid = () =>
      scanRangeForVoid(
        lo.slice(0, commonLen),
        lo[commonLen] + 1,
        hi[commonLen],
        root,
        preferLast
      );
    return preferLast
      ? (checkSide(hi, false) ?? checkMid() ?? checkSide(lo, true))
      : (checkSide(lo, true) ?? checkMid() ?? checkSide(hi, false));
  };

  const findTableBoundaryPath = (path: Path, root?: string): Path | null => {
    for (let len = path.length; len >= 1; len -= 1) {
      const p = path.slice(0, len);
      const n = getNode(p, root);
      if (n && isElementNode(n) && TABLE_BOUNDARY_TYPES.has(n.type)) return p;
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

  const isEmptyInlineElement = (node: Descendant): boolean =>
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
        !node ||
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
    removeEmptyRight = false
  ): void => {
    if (rightIdx <= 0) return;
    const parent = getNode(parentPath, root);
    if (
      !parent ||
      !isElementNode(parent) ||
      rightIdx >= parent.children.length
    ) {
      return;
    }
    const left = parent.children[rightIdx - 1];
    const right = parent.children[rightIdx];
    if (!isTextNode(left) || !isTextNode(right)) return;
    if (removeEmptyRight && right.text.length === 0) {
      removeNodes(parentPath, rightIdx, 1, root);
    } else if (hasSameLeafMarks(left, right)) {
      joinNodes([...parentPath, rightIdx], root);
    }
  };

  const pruneLeadingEmptyInlineInSubtree = (
    containerPath: Path,
    root?: string
  ): void => {
    let curPath = containerPath;
    while (true) {
      const curNode = getNode(curPath, root);
      const first =
        curNode && isElementNode(curNode) ? curNode.children[0] : undefined;
      const firstPath = [...curPath, 0];
      if (
        !first ||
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
    if (!cell || !isElementNode(cell) || cell.children.length === 0) return;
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
    if (!node || !isElementNode(node)) return;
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
    blockPath: Path,
    root: string | undefined,
    mergeText: boolean
  ): Point | null => {
    let curParent = nodePath.slice(0, -1);
    let curIdx = nodePath.at(-1) ?? 0;
    removeNodes(curParent, curIdx, 1, root);
    while (curParent.length > blockPath.length) {
      const parentNode = getNode(curParent, root);
      if (
        !parentNode ||
        !isElementNode(parentNode) ||
        !isEmptyInlineElement(parentNode)
      ) {
        break;
      }
      curIdx = curParent.at(-1) ?? 0;
      curParent = curParent.slice(0, -1);
      removeNodes(curParent, curIdx, 1, root);
    }

    const parent = getNode(curParent, root);
    if (!parent || !isElementNode(parent)) return null;

    if (mergeText && curIdx > 0 && curIdx < parent.children.length) {
      const left = parent.children[curIdx - 1];
      const right = parent.children[curIdx];
      if (isTextNode(left) && isTextNode(right)) {
        const leftLen = left.text.length;
        if (hasSameLeafMarks(left, right)) {
          joinNodes([...curParent, curIdx], root);
        }
        return { offset: leftLen, path: [...curParent, curIdx - 1] };
      }
    }

    for (const [ci, isEnd] of [
      [curIdx - 1, true],
      [curIdx, false],
    ] as const) {
      if (ci < 0 || ci >= parent.children.length) continue;
      const childPath = [...curParent, ci];
      const child = parent.children[ci];
      if (child && isInlineOrTextAt(child, childPath, root)) {
        const pt = findEdgeNonVoidTextPoint(child, childPath, isEnd);
        if (pt) return isEnd ? pt : { offset: 0, path: pt.path };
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

    if (!pathEquals(start.path, end.path)) {
      const initStartBlockPath = findTextBlockPath(start.path, root);
      const initEndBlockPath = findTextBlockPath(end.path, root);
      if (
        !pathEquals(initStartBlockPath, initEndBlockPath) &&
        pathCompare(initStartBlockPath, initEndBlockPath) < 0 &&
        !pathIsAncestor(initStartBlockPath, initEndBlockPath) &&
        !crossesTableBoundary(initStartBlockPath, initEndBlockPath, root) &&
        start.offset === 0 &&
        end.offset === 0
      ) {
        const startBlockNode = getNode(initStartBlockPath, root);
        const endBlockNode = getNode(initEndBlockPath, root);
        const startBlockFirst = startBlockNode
          ? findEdgeNonVoidTextPoint(startBlockNode, initStartBlockPath, false)
          : null;
        const endBlockFirst = endBlockNode
          ? findEdgeNonVoidTextPoint(endBlockNode, initEndBlockPath, false)
          : null;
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
              const landingBlock = getNode(landingBlockPath, root);
              const landingFirst = landingBlock
                ? findEdgeNonVoidTextPoint(
                    landingBlock,
                    landingBlockPath,
                    false
                  )
                : null;
              return landingFirst
                ? { offset: 0, path: landingFirst.path }
                : { offset: 0, path: start.path };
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
          afterLeaf &&
          isTextNode(afterLeaf) &&
          afterLeaf.text.length === 0 &&
          parent &&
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
            (prevIsInline && (!next || !isTextNode(next))) ||
            (nextIsInline && (!prev || !isTextNode(prev)));
          if (!isSpacer) {
            removeNodes(parentPath, leafIdx, 1, root);
            mergeAdjacentTextAt(parentPath, leafIdx, root);
            if (leafIdx > 0) {
              const prevPath = [...parentPath, leafIdx - 1];
              const prevNow = getNode(prevPath, root);
              if (prevNow && isTextNode(prevNow)) {
                return {
                  offset: isTextNode(prev)
                    ? prev.text.length
                    : prevNow.text.length,
                  path: prevPath,
                };
              }
              const edge = prevNow
                ? findEdgeNonVoidTextPoint(prevNow, prevPath, true)
                : null;
              if (edge) return edge;
            }
            const nextNow = getNode(start.path, root);
            if (nextNow) {
              const edge = findEdgeNonVoidTextPoint(nextNow, start.path, false);
              if (edge) return edge;
            }
          }
        }
      }
      return { offset: start.offset, path: start.path };
    }

    const commonLen = commonPathLength(start.path, end.path);
    if (commonLen >= start.path.length || commonLen >= end.path.length) {
      return { offset: start.offset, path: start.path };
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

    const pruneEmptyStartInline = (path: Path, offset: number): Point => {
      const candidate = path.slice(0, -1);
      if (candidate.length <= startBlockPath.length) return { offset, path };
      const inlineNode = getNode(candidate, root);
      if (!inlineNode || !isEmptyInlineElement(inlineNode)) {
        return { offset, path };
      }
      return (
        removeAndSettleInline(candidate, startBlockPath, root, sameBlock) ?? {
          offset,
          path,
        }
      );
    };

    // 1. Trim end leaf and preceding siblings
    const endLeaf = getNode(end.path, root);
    if (endLeaf && isTextNode(endLeaf)) {
      const delLen = Math.min(end.offset, endLeaf.text.length);
      if (delLen > 0) deleteText(end.path, 0, delLen, root);
    }
    for (let depth = end.path.length - 1; depth > commonLen; depth -= 1) {
      removeOrClearRange(end.path.slice(0, depth), 0, end.path[depth]);
    }

    // 2. Clear or remove middle siblings strictly between start and end
    removeOrClearRange(
      commonAncestor,
      sChild + 1,
      eChild,
      crossesTable && findTableBoundaryPath(commonAncestor, root) !== null
    );

    // 3. Trim start leaf and following siblings
    const startLeaf = getNode(start.path, root);
    if (
      startLeaf &&
      isTextNode(startLeaf) &&
      startLeaf.text.length > start.offset
    ) {
      deleteText(
        start.path,
        start.offset,
        startLeaf.text.length - start.offset,
        root
      );
    }
    for (let depth = start.path.length - 1; depth > commonLen; depth -= 1) {
      const parentPath = start.path.slice(0, depth);
      removeOrClearRange(
        parentPath,
        start.path[depth] + 1,
        getChildCount(parentPath, root)
      );
    }

    if (crossesTable) return pruneEmptyStartInline(start.path, start.offset);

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

      const result = pruneEmptyStartInline(start.path, start.offset);
      mergeAdjacentTextAt(
        result.path.slice(0, -1),
        (result.path.at(-1) ?? 0) + 1,
        root,
        true
      );
      return result;
    }

    // 4b. Cross-block delete: prune emptied start inlines, then merge surviving end block into start block
    const commonCountBeforePrune = getChildCount(commonAncestor, root);
    const result = pruneEmptyStartInline(start.path, start.offset);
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
      startBlock &&
      endBlockAfter &&
      isElementNode(startBlock) &&
      isElementNode(endBlockAfter) &&
      !hasVoidAncestor(startBlockPath, root) &&
      !hasVoidAncestor(survivingEndBlockPath, root) &&
      activeSchema.canPlace(endBlockAfter.children, {
        parentType: startBlock.type,
      })
    ) {
      const endInlineChildren = cloneValue(endBlockAfter.children);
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
    if (!finalNode || !isTextNode(finalNode)) {
      const blockNow = getNode(startBlockPath, root);
      const fallback =
        blockNow && isElementNode(blockNow)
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
    const scanInlineVoid = (
      node: Descendant,
      path: Path
    ): Path | 'stop' | null => {
      if (isTextNode(node)) return node.text.length > 0 ? 'stop' : null;
      if (!isInlineElementAt(path, targetRoot)) return 'stop';
      if (isVoidElement(node)) return path;
      return findInListDir(node.children, isBackward, (ch, i) =>
        scanInlineVoid(ch, [...path, i])
      );
    };
    for (
      let depth = anchorPt.path.length - 1;
      depth >= curBlockPath.length;
      depth -= 1
    ) {
      const parentPath = anchorPt.path.slice(0, depth);
      const parent = getNode(parentPath, targetRoot);
      if (!parent || !isElementNode(parent)) continue;
      const idx = anchorPt.path[depth];
      const hit = findInListDir(
        parent.children,
        isBackward,
        (ch, i) => scanInlineVoid(ch, [...parentPath, i]),
        isBackward ? 0 : idx + 1,
        isBackward ? idx : parent.children.length
      );
      if (hit === 'stop') break;
      if (hit) {
        const nextSelPt = removeAndSettleInline(
          hit,
          curBlockPath,
          targetRoot,
          true
        );
        if (updateSelection && nextSelPt) {
          setCollapsedSelection(nextSelPt, targetRoot);
        }
        return;
      }
    }

    const adj = findAdjacentTextLeaf(anchorPt.path, isBackward, targetRoot);
    if (!adj) return;
    const [adjLeaf, adjPath] = adj;

    const adjBlockPath = findTextBlockPath(adjPath, targetRoot);
    const sameBlock = pathEquals(curBlockPath, adjBlockPath);
    const loPath = isBackward ? adjPath : anchorPt.path;
    const hiPath = isBackward ? anchorPt.path : adjPath;

    if (
      hasVoidAncestor(adjPath, targetRoot) ||
      findVoidBetweenPath(loPath, hiPath, targetRoot, isBackward) !== null ||
      (!sameBlock &&
        crossesTableBoundary(
          isBackward ? adjBlockPath : curBlockPath,
          isBackward ? curBlockPath : adjBlockPath,
          targetRoot
        ))
    ) {
      return;
    }

    const adjLen = adjLeaf.text.length;
    const adjOffset =
      sameBlock && adjLen > 0
        ? isBackward
          ? Math.max(0, adjLen - distance)
          : Math.min(distance, adjLen)
        : isBackward
          ? adjLen
          : 0;
    const adjPt: Point = { offset: adjOffset, path: adjPath };
    const nextPt = deleteExpandedTextRange(
      isBackward ? adjPt : anchorPt,
      isBackward ? anchorPt : adjPt,
      targetRoot,
      false
    );
    if (updateSelection && nextPt) setCollapsedSelection(nextPt, targetRoot);
  };

  const deleteTextFromHandle = (
    pathOrOpts?: Path | Record<string, unknown>,
    offset?: number,
    length?: number,
    root?: string
  ): void => {
    if (Array.isArray(pathOrOpts)) {
      deleteText(pathOrOpts, offset ?? 0, length ?? 0, root);
      return;
    }
    const opts = isObjRec(pathOrOpts) ? pathOrOpts : undefined;
    const rawOptRoot = typeof opts?.root === 'string' ? opts.root : undefined;
    const optRoot = normalizeRoot(rawOptRoot);
    const reverse = opts?.reverse !== false;
    const rawAt = opts?.at;
    let targetPt: Point | null = null;
    let targetRoot: string | undefined = optRoot;
    let updateSelection = false;
    let range: { readonly anchor: Point; readonly focus: Point } | null = null;

    if (rawAt === undefined) {
      const curSel = tx.selection();
      if (curSel?.kind !== 'text') return;
      const selRoot = normalizeRoot(curSel.root);
      if (rawOptRoot !== undefined && optRoot !== selRoot) return;
      targetRoot = selRoot;
      range = curSel;
      updateSelection = true;
    } else if (isRangeLike(rawAt)) {
      const resolved = resolveRangeRoot(rawAt, rawOptRoot);
      if (resolved === INVALID_ROOT) return;
      targetRoot = resolved;
      range = rawAt;
    } else if (isPointLike(rawAt)) {
      const ptRoot = normalizeRoot(rawAt.root);
      if (
        rawOptRoot !== undefined &&
        rawAt.root !== undefined &&
        optRoot !== ptRoot
      ) {
        return;
      }
      targetPt = rawAt;
      targetRoot = rawOptRoot !== undefined ? optRoot : ptRoot;
    } else if (Array.isArray(rawAt)) {
      targetPt = (
        reverse
          ? tx.points.end(rawAt, optRoot)
          : tx.points.start(rawAt, optRoot)
      ) as Point | null;
    } else {
      return;
    }

    if (range) {
      if (isRangeExpanded(range.anchor, range.focus)) {
        const hadSelection = tx.selection() !== null;
        const nextPt = deleteExpandedTextRange(
          range.anchor,
          range.focus,
          targetRoot,
          opts?.hanging !== true
        );
        if (
          (updateSelection || (hadSelection && tx.selection() === null)) &&
          nextPt
        ) {
          setCollapsedSelection(nextPt, targetRoot);
        }
        return;
      }
      targetPt = range.anchor;
    }

    if (!targetPt) return;
    const rawDist = opts?.distance;
    const distance =
      typeof rawDist === 'number' && Number.isFinite(rawDist) && rawDist >= 1
        ? Math.floor(rawDist)
        : 1;
    const leaf = getNode(targetPt.path, targetRoot);
    if (!leaf) return;
    if (!isTextNode(leaf) || hasVoidAncestor(targetPt.path, targetRoot)) {
      let inlineVoidPath: Path | null = null;
      if (
        isElementNode(leaf) &&
        activeSchema.isInline(leaf.type) &&
        activeSchema.isVoid(leaf.type)
      ) {
        inlineVoidPath = targetPt.path;
      } else {
        for (let depth = targetPt.path.length - 1; depth >= 1; depth -= 1) {
          const ancPath = targetPt.path.slice(0, depth);
          const anc = getNode(ancPath, targetRoot);
          if (
            anc &&
            isElementNode(anc) &&
            activeSchema.isInline(anc.type) &&
            activeSchema.isVoid(anc.type)
          ) {
            inlineVoidPath = ancPath;
            break;
          }
        }
      }
      if (inlineVoidPath) {
        const blockPath = findTextBlockPath(inlineVoidPath, targetRoot);
        const nextSelPt = removeAndSettleInline(
          inlineVoidPath,
          blockPath,
          targetRoot,
          true
        );
        if (updateSelection && nextSelPt) {
          setCollapsedSelection(nextSelPt, targetRoot);
        }
      }
      return;
    }
    deleteCollapsedInDirection(
      { offset: clampOffset(targetPt.offset, leaf), path: targetPt.path },
      leaf,
      reverse,
      distance,
      typeof opts?.unit === 'string' ? opts.unit : 'character',
      targetRoot,
      updateSelection
    );
  };

  return { deleteExpandedTextRange, deleteTextFromHandle, hasVoidAncestor };
}
