import {
  cloneValue,
  comparePoints,
  hasSameLeafMarks,
  pathCompare,
  pathEquals,
  pathIsAncestor,
} from './clone';
import { findAncestor } from './node-query';
import { isNumber, isObj, isString } from './plugin-utils';
import { findElement } from './schema-content';
import { TABLE_BOUNDARY_TYPES, TABLE_CELL_TYPES } from './selected-cells';
import { normalizeRoot } from './step-validate';
import type { Transaction } from './tx';
import { parentAndIndex } from './tx-utils';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const words = (s: string) => new Set(s.split(' '));
const DEFAULT_INLINE_TYPES =
  /*#__PURE__*/
  (() => words('a comment date inline_equation link mention span'))();
const DEFAULT_VOID_TYPES =
  /*#__PURE__*/
  (() => words('hr image img'))();
const NON_TEXT_CONTAINER_TYPES =
  /*#__PURE__*/
  (() => words('ol ul'))();

export const INVALID_ROOT =
  /*#__PURE__*/
  Symbol('invalidRoot');

const isObjRec = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && !Array.isArray(v);

export const isRangeLike = (
  v: unknown
): v is {
  readonly anchor: Point;
  readonly focus: Point;
  readonly root?: string;
} => isObjRec(v) && Boolean(v.anchor && v.focus);

export const isPointLike = (v: unknown): v is Point =>
  isObjRec(v) && Array.isArray(v.path) && isNumber(v.offset);

export const isRangeExpanded = (anchor: Point, focus: Point): boolean =>
  !pathEquals(anchor.path, focus.path) || anchor.offset !== focus.offset;

export const orderRangePoints = (
  anchor: Point,
  focus: Point
): readonly [Point, Point] =>
  comparePoints(anchor, focus) <= 0 ? [anchor, focus] : [focus, anchor];

export function commonPathLength(a: Path, b: Path): number {
  let len = 0;
  for (
    const min = Math.min(a.length, b.length);
    len < min && a[len] === b[len];
  ) {
    len += 1;
  }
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

export const clampLeafOffset = (offset: number, leaf: TextNode): number =>
  Math.max(0, Math.min(offset, leaf.text.length));

/** Walks sibling subtrees in document direction starting from `path`, stopping on `'stop'`. */
export function findAdjacentNode<T>(
  path: Path,
  reverse: boolean,
  getSiblings: (parent: Path) => readonly Descendant[] | null,
  visitText: (node: TextNode, path: Path) => T | 'stop' | null,
  visitElement: (
    node: ElementNode,
    path: Path
  ) => T | 'stop' | null | undefined,
  minDepth = 0
): T | null {
  const edge = (node: Descendant, at: Path): T | 'stop' | null => {
    if (isTextNode(node)) return visitText(node, at);
    const hit = visitElement(node, at);
    return hit !== undefined
      ? hit
      : findInListDir(node.children, reverse, (c, i) => edge(c, [...at, i]));
  };
  for (let depth = path.length - 1; depth >= minDepth; depth -= 1) {
    const parent = path.slice(0, depth);
    const siblings = getSiblings(parent);
    if (!siblings) continue;
    const idx = path[depth];
    const hit = findInListDir(
      siblings,
      reverse,
      (node, i) => edge(node, [...parent, i]),
      reverse ? 0 : idx + 1,
      reverse ? idx : siblings.length
    );
    if (hit !== null) return hit === 'stop' ? null : hit;
  }
  return null;
}

/** Creates text-range and collapsed deletion helpers bound to a transaction handle. */
export function createTxDeleteHelpers(
  tx: Pick<
    Transaction,
    'deleteText' | 'insertNodes' | 'joinNodes' | 'removeNodes' | 'schema'
  >,
  setCollapsedSelection: (pt: Point, root?: string) => void,
  getNode: (path: Path, root?: string) => Descendant | null,
  childrenAt: (path: Path, root?: string) => readonly Descendant[],
  findEdgeTextPoint: (
    path: Path,
    isLast: boolean,
    root?: string
  ) => Point | null,
  isDeferringCompositionMerge?: () => boolean
) {
  const { deleteText, insertNodes, joinNodes, removeNodes, schema } = tx;
  const nodeDef = (node: ElementNode) => schema.nodes.get(node.type);
  const removeNodeAt = (path: Path, root?: string) => {
    const [p, i] = parentAndIndex(path);
    removeNodes(p, i, 1, root);
  };
  const isRequiredPrefixSlot = (parent: Path, index: number, root?: string) => {
    if (!parent.length) {
      return !root && Boolean(schema.rootConstraint?.prefix[index]);
    }
    const node = getNode(parent, root);
    return (
      isElementNode(node) && Boolean(nodeDef(node)?.contentPrefix?.[index])
    );
  };

  const isVoidElement = (node: Descendant | null | undefined): boolean =>
    Boolean(
      isElementNode(node) &&
      (schema.isVoid(node.type) ||
        (!schema.nodes.has(node.type) && DEFAULT_VOID_TYPES.has(node.type)))
    );

  const isInlineElementAt = (path: Path, root?: string): boolean => {
    if (path.length < 2) return false;
    const node = getNode(path, root);
    if (!isElementNode(node)) return false;
    const def = nodeDef(node);
    if (def?.inline !== undefined) return def.inline;
    if (schema.isInline(node.type)) return true;
    if (isVoidElement(node)) return DEFAULT_INLINE_TYPES.has(node.type);
    const parent = getNode(path.slice(0, -1), root);
    return (
      (isElementNode(parent) && parent.children.some(isTextNode)) ||
      DEFAULT_INLINE_TYPES.has(node.type)
    );
  };

  const isInlineOrTextAt = (node: Descendant, path: Path, root?: string) =>
    isTextNode(node) || isInlineElementAt(path, root);

  const findAncestorPath = (
    path: Path,
    root: string | undefined,
    pred: (node: ElementNode, p: Path) => boolean
  ): Path | null =>
    findAncestor(getNode, path, root, null, pred, path.length)?.[1] ?? null;

  const findTextBlockPath = (leafPath: Path, root?: string): Path => {
    let cur = leafPath.slice(0, -1);
    while (cur.length >= 2 && isInlineElementAt(cur, root)) {
      cur = cur.slice(0, -1);
    }
    return cur;
  };

  const hasVoidAncestor = (path: Path, root?: string) =>
    findAncestorPath(path, root, isVoidElement) !== null;

  const findTableBoundaryPath = (path: Path, root?: string) =>
    findAncestorPath(
      path,
      root,
      (n) => isElementNode(n) && TABLE_BOUNDARY_TYPES.has(n.type)
    );

  const crossesTableBoundary = (a: Path, b: Path, root?: string) => {
    const ta = findTableBoundaryPath(a, root);
    const tb = findTableBoundaryPath(b, root);
    return ta === null ? tb !== null : tb === null || !pathEquals(ta, tb);
  };

  const isEmptyText = (node: Descendant | null | undefined) =>
    isTextNode(node) && !node.text;

  const isEmptyNode = (node: Descendant | null): boolean =>
    isTextNode(node)
      ? !node.text
      : isElementNode(node) &&
        !isVoidElement(node) &&
        node.children.every(isEmptyNode);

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
  ) =>
    findAdjacentNode(
      path,
      reverse,
      (parent) => childrenAt(parent, root),
      visitText,
      visitElement,
      block?.length ?? 0
    );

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
      (node) =>
        policy === 'stopAtVoid'
          ? isVoidElement(node)
            ? 'stop'
            : undefined
          : policy?.(node)
            ? null
            : undefined
    );

  const findEdgeNonVoidTextPoint = (
    node: Descendant | null,
    path: Path,
    isEnd: boolean
  ): Point | null =>
    !node
      ? null
      : isTextNode(node)
        ? { offset: isEnd ? node.text.length : 0, path }
        : isVoidElement(node)
          ? null
          : findInListDir(node.children, isEnd, (ch, i) =>
              findEdgeNonVoidTextPoint(ch, [...path, i], isEnd)
            );
  const firstTextPoint = (path: Path, root?: string) =>
    findEdgeNonVoidTextPoint(getNode(path, root), path, false);

  const mergeAdjacentTextAt = (
    parentPath: Path,
    rightIdx: number,
    root?: string,
    removeEmptyRight = false,
    knownParent?: ElementNode
  ): number | undefined => {
    const parent =
      rightIdx > 0 ? (knownParent ?? getNode(parentPath, root)) : null;
    if (!isElementNode(parent) || rightIdx >= parent.children.length) {
      return undefined;
    }
    const left = parent.children[rightIdx - 1];
    const right = parent.children[rightIdx];
    if (!isTextNode(left) || !isTextNode(right)) return undefined;
    if (!isDeferringCompositionMerge?.()) {
      if (removeEmptyRight && !right.text.length) {
        removeNodes(parentPath, rightIdx, 1, root);
      } else if (hasSameLeafMarks(left, right)) {
        joinNodes([...parentPath, rightIdx], root);
      }
    }
    return left.text.length;
  };

  const pruneLeadingEmptyInline = (containerPath: Path, root?: string) => {
    for (let cur = containerPath; ;) {
      const node = getNode(cur, root);
      const first = isElementNode(node) ? node.children[0] : undefined;
      const firstPath = [...cur, 0];
      if (
        !isElementNode(first) ||
        isVoidElement(first) ||
        !isInlineElementAt(firstPath, root)
      ) {
        break;
      }
      if (isEmptyNode(first)) {
        removeNodeAt(firstPath, root);
        break;
      }
      cur = firstPath;
    }
  };

  const clearTableCellsInSubtree = (path: Path, root?: string): void => {
    const node = getNode(path, root);
    if (!isElementNode(node)) return;
    if (!TABLE_CELL_TYPES.has(node.type)) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        clearTableCellsInSubtree([...path, i], root);
      }
      return;
    }
    if (!node.children.length) return;
    if (node.children.length > 1) {
      removeNodes(path, 1, node.children.length - 1, root);
    }
    const firstPath = [...path, 0];
    const first = getNode(firstPath, root);
    if (!first) return;
    if (isTextNode(first)) {
      if (first.text.length) deleteText(firstPath, 0, first.text.length, root);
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
      removeNodes(path, 0, 1, root);
      insertNodes(
        path,
        0,
        [{ children: [{ text: '' }], type: 'paragraph' }],
        root
      );
      return;
    }
    if (first.children.length === 1 && isEmptyText(first.children[0])) return;
    if (first.children.length) {
      removeNodes(firstPath, 0, first.children.length, root);
    }
    insertNodes(firstPath, 0, [{ text: '' }], root);
  };

  /** Removes `nodePath`, prunes emptied inline ancestors up to `blockPath`, and places caret safely. */
  const removeAndSettleInline = (
    nodePath: Path,
    blockPath: Path | undefined,
    root: string | undefined,
    mergeText: boolean
  ): Point | null => {
    let [curParent, curIdx] = parentAndIndex(nodePath);
    removeNodes(curParent, curIdx, 1, root);
    const stopDepth = blockPath?.length ?? curParent.length;
    while (curParent.length > stopDepth) {
      const parentNode = getNode(curParent, root);
      if (!isElementNode(parentNode) || !isEmptyNode(parentNode)) break;
      [curParent, curIdx] = parentAndIndex(curParent);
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
      const child = parent.children[ci];
      if (!child) continue;
      const childPath = [...curParent, ci];
      const pt = !blockPath
        ? findEdgeTextPoint(childPath, isEnd, root)
        : isInlineOrTextAt(child, childPath, root)
          ? findEdgeNonVoidTextPoint(child, childPath, isEnd)
          : null;
      if (pt) return pt;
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
    const resolveEp = (pt: Point) => {
      const node = getNode(pt.path, root);
      return !node
        ? null
        : isTextNode(node)
          ? { offset: clampLeafOffset(pt.offset, node), path: pt.path }
          : findEdgeNonVoidTextPoint(node, pt.path, pt.offset !== 0);
    };
    const anchor = resolveEp(rawAnchor);
    const focus = resolveEp(rawFocus);
    if (!anchor || !focus) return null;

    const [start, initialEnd] = orderRangePoints(anchor, focus);
    let end = initialEnd;
    if (
      (hasVoidAncestor(start.path, root) || hasVoidAncestor(end.path, root)) &&
      pathEquals(
        findTextBlockPath(start.path, root),
        findTextBlockPath(end.path, root)
      )
    ) {
      return null;
    }

    if (!start.offset && !end.offset && !pathEquals(start.path, end.path)) {
      const sBlock = findTextBlockPath(start.path, root);
      const eBlock = findTextBlockPath(end.path, root);
      const sFirst = firstTextPoint(sBlock, root);
      const eFirst = firstTextPoint(eBlock, root);
      if (
        pathCompare(sBlock, eBlock) < 0 &&
        !pathIsAncestor(sBlock, eBlock) &&
        !crossesTableBoundary(sBlock, eBlock, root) &&
        sFirst &&
        pathEquals(start.path, sFirst.path) &&
        eFirst &&
        pathEquals(end.path, eFirst.path)
      ) {
        if (unhangHanging) {
          const prevAdj = findAdjacentTextLeaf(end.path, true, root);
          if (
            prevAdj &&
            !hasVoidAncestor(prevAdj[1], root) &&
            pathCompare(start.path, prevAdj[1]) <= 0 &&
            !crossesTableBoundary(
              sBlock,
              findTextBlockPath(prevAdj[1], root),
              root
            )
          ) {
            end = { offset: prevAdj[0].text.length, path: prevAdj[1] };
          }
        } else if (
          sBlock.length === eBlock.length &&
          pathEquals(sBlock.slice(0, -1), eBlock.slice(0, -1))
        ) {
          const [anc, sChild] = parentAndIndex(sBlock);
          const eChild = eBlock.at(-1);
          if (
            eChild !== undefined &&
            eChild > sChild &&
            !isRequiredPrefixSlot(anc, sChild, root)
          ) {
            const before = childrenAt(anc, root).length;
            removeNodes(anc, sChild, eChild - sChild, root);
            const landingBlock = [
              ...anc,
              Math.max(
                0,
                eChild - Math.max(0, before - childrenAt(anc, root).length)
              ),
            ];
            return {
              offset: 0,
              path: firstTextPoint(landingBlock, root)?.path ?? start.path,
            };
          }
        }
      }
    }

    if (pathEquals(start.path, end.path)) {
      if (end.offset > start.offset) {
        deleteText(start.path, start.offset, end.offset - start.offset, root);
        const [parentPath, leafIdx] = parentAndIndex(start.path);
        const parent = parentPath.length ? getNode(parentPath, root) : null;
        if (
          isEmptyText(getNode(start.path, root)) &&
          isElementNode(parent) &&
          parent.children.length > 1
        ) {
          const prev = parent.children[leafIdx - 1];
          const next = parent.children[leafIdx + 1];
          const isSpacer =
            (prev !== undefined &&
              isInlineElementAt([...parentPath, leafIdx - 1], root) &&
              !isTextNode(next)) ||
            (next !== undefined &&
              isInlineElementAt([...parentPath, leafIdx + 1], root) &&
              !isTextNode(prev));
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
            return firstTextPoint(start.path, root) ?? start;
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
    ) => {
      if (to <= from) return;
      if (!crossesTable) {
        removeNodes(parentPath, from, to - from, root);
        return;
      }
      const inTable = findTableBoundaryPath(parentPath, root) !== null;
      for (let idx = to - 1; idx >= from; idx -= 1) {
        const sibPath = [...parentPath, idx];
        const sib = getNode(sibPath, root);
        if (
          forceClearTable ||
          (inTable &&
            sib &&
            findElement([sib], (n) =>
              TABLE_BOUNDARY_TYPES.has(n.type) ? true : null
            ))
        ) {
          clearTableCellsInSubtree(sibPath, root);
        } else removeNodes(parentPath, idx, 1, root);
      }
    };

    const pruneEmptyStartInline = (): Point => {
      const cand = start.path.slice(0, -1);
      return cand.length > startBlockPath.length &&
        isEmptyNode(getNode(cand, root))
        ? (removeAndSettleInline(cand, startBlockPath, root, sameBlock) ??
            start)
        : start;
    };

    const trimEndpoint = ({ offset, path }: Point, fromStart: boolean) => {
      const leaf = getNode(path, root);
      if (isTextNode(leaf)) {
        const len = fromStart
          ? leaf.text.length - offset
          : Math.min(offset, leaf.text.length);
        if (len > 0) deleteText(path, fromStart ? offset : 0, len, root);
      }
      for (let depth = path.length - 1; depth > commonLen; depth -= 1) {
        const parent = path.slice(0, depth);
        removeOrClearRange(
          parent,
          fromStart ? path[depth] + 1 : 0,
          fromStart ? childrenAt(parent, root).length : path[depth]
        );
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
        if (isElementNode(rightNode)) pruneLeadingEmptyInline(rightPath, root);
        const rightAfter = getNode(rightPath, root);
        if (rightAfter && isEmptyNode(rightAfter)) {
          removeNodes(commonAncestor, sChild + 1, 1, root);
        }
      }
      const result = pruneEmptyStartInline();
      const [p, i] = parentAndIndex(result.path);
      mergeAdjacentTextAt(p, i + 1, root, true);
      return result;
    }

    const commonBefore = childrenAt(commonAncestor, root).length;
    const result = pruneEmptyStartInline();
    const survivingEndBlockPath: Path = [
      ...commonAncestor,
      sChild + 1 - (commonBefore - childrenAt(commonAncestor, root).length),
      ...new Array<number>(
        Math.max(0, endBlockPath.length - commonLen - 1)
      ).fill(0),
    ];
    pruneLeadingEmptyInline(survivingEndBlockPath, root);

    const startBlock = getNode(startBlockPath, root);
    const endBlockAfter = getNode(survivingEndBlockPath, root);
    if (isVoidElement(endBlockAfter) && !isVoidElement(startBlock)) {
      removeNodeAt(survivingEndBlockPath, root);
      return result;
    }
    if (isVoidElement(startBlock) && !isVoidElement(endBlockAfter)) {
      removeNodeAt(startBlockPath, root);
      return (
        findEdgeTextPoint(startBlockPath, false, root) ?? {
          offset: 0,
          path: [...startBlockPath, 0],
        }
      );
    }
    const startDef = isElementNode(startBlock)
      ? nodeDef(startBlock)
      : undefined;
    const endDef = isElementNode(endBlockAfter)
      ? nodeDef(endBlockAfter)
      : undefined;
    if (
      isElementNode(startBlock) &&
      isElementNode(endBlockAfter) &&
      !startDef?.isolating &&
      !endDef?.isolating &&
      !hasVoidAncestor(startBlockPath, root) &&
      !hasVoidAncestor(survivingEndBlockPath, root) &&
      schema.canPlace(endBlockAfter.children, { parentType: startBlock.type })
    ) {
      const startPlain = startDef?.slice?.plainText;
      const endPlain = endDef?.slice?.plainText;
      const sameParent =
        startBlockPath.length === commonLen + 1 &&
        survivingEndBlockPath.length === commonLen + 1;
      if (
        endPlain &&
        !startPlain &&
        sameParent &&
        isEmptyNode(startBlock) &&
        !isRequiredPrefixSlot(commonAncestor, startBlockPath[commonLen], root)
      ) {
        removeNodeAt(startBlockPath, root);
        return { ...result, offset: 0, path: [...startBlockPath, 0] };
      }
      const stripMarks = startPlain && !endPlain;
      const endKids = stripMarks
        ? endBlockAfter.children.map((ch) =>
            isTextNode(ch)
              ? {
                  text: ch.text,
                  ...(ch.authored ? { authored: ch.authored } : {}),
                }
              : cloneValue(ch)
          )
        : cloneValue(endBlockAfter.children);
      const isTrivial =
        !endKids.length ||
        (endKids.length === 1 &&
          isEmptyText(endKids[0]) &&
          Object.keys(endKids[0]).length === 1);
      const lastStart = startBlock.children.at(-1);
      if (
        sameParent &&
        !stripMarks &&
        (!isTrivial ||
          !endKids.length ||
          (lastStart && hasSameLeafMarks(lastStart, endKids[0])))
      ) {
        joinNodes(survivingEndBlockPath, root);
      } else {
        const insertIdx = pathIsAncestor(startBlockPath, survivingEndBlockPath)
          ? Math.min(
              startBlock.children.length,
              (result.path[startBlockPath.length] ?? 0) + 1
            )
          : startBlock.children.length;

        removeNodeAt(survivingEndBlockPath, root);
        for (
          let cur = survivingEndBlockPath.slice(0, -1);
          cur.length > commonLen;
        ) {
          const n = getNode(cur, root);
          if (
            !isElementNode(n) ||
            n.children.length > 0 ||
            TABLE_BOUNDARY_TYPES.has(n.type)
          ) {
            break;
          }
          removeNodeAt(cur, root);
          cur = cur.slice(0, -1);
        }

        if (!isTrivial) {
          const safeIdx = Math.min(
            insertIdx,
            childrenAt(startBlockPath, root).length
          );
          insertNodes(startBlockPath, safeIdx, endKids, root);
          mergeAdjacentTextAt(startBlockPath, safeIdx, root);
        }
      }
    }

    if (!isTextNode(getNode(result.path, root))) {
      return firstTextPoint(startBlockPath, root) ?? result;
    }
    return result;
  };

  const deleteAtPoint = (
    targetPt: Point,
    targetRoot: string | undefined,
    updateSelection: boolean,
    opts?: Record<string, unknown>
  ): void => {
    const setSel = (pt: Point | null) => {
      if (updateSelection && pt) setCollapsedSelection(pt, targetRoot);
    };
    const rawDist = opts?.distance;
    const distance =
      isNumber(rawDist) && Number.isFinite(rawDist) && rawDist >= 1
        ? Math.floor(rawDist)
        : 1;
    const leaf = getNode(targetPt.path, targetRoot);
    if (!leaf) return;
    if (!isTextNode(leaf) || hasVoidAncestor(targetPt.path, targetRoot)) {
      const voidPath = findAncestorPath(
        targetPt.path,
        targetRoot,
        (n) =>
          isElementNode(n) && schema.isInline(n.type) && schema.isVoid(n.type)
      );
      if (voidPath) {
        setSel(
          removeAndSettleInline(
            voidPath,
            findTextBlockPath(voidPath, targetRoot),
            targetRoot,
            true
          )
        );
      }
      return;
    }
    const anchorPt = {
      offset: clampLeafOffset(targetPt.offset, leaf),
      path: targetPt.path,
    };
    const isBackward = opts?.reverse !== false;
    const unit = isString(opts?.unit) ? opts.unit : 'character';
    const avail = isBackward
      ? anchorPt.offset
      : leaf.text.length - anchorPt.offset;
    if (avail > 0) {
      let delLen =
        unit === 'block' || unit === 'line' ? avail : Math.min(distance, avail);
      if (unit === 'word') {
        let cursor = anchorPt.offset;
        const step = isBackward ? -1 : 1;
        const skip = (ws: boolean) => {
          while (
            (isBackward ? cursor > 0 : cursor < leaf.text.length) &&
            /\s/.test(leaf.text[isBackward ? cursor - 1 : cursor]) === ws
          ) {
            cursor += step;
          }
        };
        for (let d = 0; d < distance; d += 1) {
          skip(true);
          skip(false);
        }
        delLen = Math.max(1, Math.abs(cursor - anchorPt.offset));
      }
      const delStart = isBackward ? anchorPt.offset - delLen : anchorPt.offset;
      deleteText(anchorPt.path, delStart, delLen, targetRoot);
      if (isBackward) setSel({ offset: delStart, path: anchorPt.path });
      return;
    }

    const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
    const hit = findAdjacent<Path>(
      anchorPt.path,
      isBackward,
      targetRoot,
      (node) => (node.text.length > 0 ? 'stop' : null),
      (node, path) =>
        isInlineElementAt(path, targetRoot)
          ? isVoidElement(node)
            ? path
            : undefined
          : 'stop',
      curBlockPath
    );
    if (hit) {
      setSel(removeAndSettleInline(hit, curBlockPath, targetRoot, true));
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
      ([curBlockPath, adjBlockPath].some((p) => {
        const n = getNode(p, targetRoot);
        return isElementNode(n) && nodeDef(n)?.isolating;
      }) ||
        crossesTableBoundary(curBlockPath, adjBlockPath, targetRoot))
    ) {
      return;
    }
    const count = sameBlock ? Math.min(distance, adjLeaf.text.length) : 0;
    setSel(
      deleteExpandedTextRange(
        anchorPt,
        {
          offset: isBackward ? adjLeaf.text.length - count : count,
          path: adjPath,
        },
        targetRoot,
        false
      )
    );
  };

  return {
    deleteAtPoint,
    deleteExpandedTextRange,
    findAdjacentTextLeaf,
    hasVoidAncestor,
    removeAndSettleInline,
  };
}
