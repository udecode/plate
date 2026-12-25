import {
  cloneValue,
  comparePoints,
  hasSameLeafMarks,
  pathCompare,
  pathEquals,
  pathIsAncestor,
} from './clone';
import { findAncestor, findEdgeTextPointIn, isEmptyNode } from './node-query';
import { isNumber, isObj, isString } from './plugin-utils';
import { graphemeStep, words } from './render-values';
import { findElement } from './schema';
import { mintRawPath, rawChild, rawParent, type RawPath } from './scope-coords';
import { TABLE_BOUNDARY_TYPES, TABLE_CELL_TYPES } from './selected-cells';
import { normalizeRoot } from './step-validate';
import { getNodeAtDoc } from './steps';
import {
  childrenAt,
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  isRedundantEmptyLeaf,
  mergeTextAt,
} from './tx-operations';
import type { TxDraft } from './tx-types';
import { optRoot, parentAndIndex } from './tx-utils';
import type { Descendant, ElementNode, Path, Point, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const DEFAULT_INLINE_TYPES =
  /*#__PURE__*/
  words('a comment date inline_equation link mention span');
const DEFAULT_VOID_TYPES =
  /*#__PURE__*/
  words('hr image img');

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

const isVoidElement = (
  draft: TxDraft,
  node: Descendant | null | undefined
): boolean =>
  Boolean(
    isElementNode(node) &&
    (draft.activeSchema.isVoid(node.type) ||
      (!draft.activeSchema.nodes.has(node.type) &&
        DEFAULT_VOID_TYPES.has(node.type)))
  );

const isInlineElementAt = (
  draft: TxDraft,
  path: Path,
  root?: string
): boolean => {
  if (path.length < 2) return false;
  const rp = mintRawPath(path);
  const node = getNode(draft, rp, root);
  if (!isElementNode(node)) return false;
  const def = draft.activeSchema.nodes.get(node.type);
  if (def?.inline !== undefined) return def.inline;
  if (draft.activeSchema.isInline(node.type)) return true;
  if (isVoidElement(draft, node)) return DEFAULT_INLINE_TYPES.has(node.type);
  const parent = getNode(draft, rawParent(rp), root);
  return (
    (isElementNode(parent) && parent.children.some(isTextNode)) ||
    DEFAULT_INLINE_TYPES.has(node.type)
  );
};

const findAncestorPath = (
  draft: TxDraft,
  path: Path,
  root: string | undefined,
  pred: (node: ElementNode, p: Path) => boolean
): Path | null =>
  findAncestor(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    path,
    root,
    null,
    pred,
    path.length
  )?.[1] ?? null;

const findTextBlockPath = (draft: TxDraft, leafPath: Path, root?: string) => {
  let cur = leafPath.slice(0, -1);
  while (cur.length >= 2 && isInlineElementAt(draft, cur, root)) {
    cur = cur.slice(0, -1);
  }
  return cur;
};

const hasVoidAncestor = (draft: TxDraft, path: Path, root?: string) =>
  findAncestorPath(draft, path, root, (n) => isVoidElement(draft, n)) !== null;

const findTableBoundaryPath = (draft: TxDraft, path: Path, root?: string) =>
  findAncestorPath(draft, path, root, (n) => TABLE_BOUNDARY_TYPES.has(n.type));

const crossesTableBoundary = (
  draft: TxDraft,
  a: Path,
  b: Path,
  root?: string
) => {
  const ta = findTableBoundaryPath(draft, a, root);
  const tb = findTableBoundaryPath(draft, b, root);
  return ta === null ? tb !== null : tb === null || !pathEquals(ta, tb);
};

const isEmptyDraftNode = (draft: TxDraft, node: Descendant | null): boolean =>
  isEmptyNode(node, (el) => isVoidElement(draft, el));

export const findAdjacentTextLeaf = (
  draft: TxDraft,
  path: Path,
  reverse: boolean,
  root?: string,
  policy?: 'stopAtVoid' | ((node: ElementNode) => boolean)
) =>
  findAdjacentNode<readonly [TextNode, Path]>(
    path,
    reverse,
    (parent) => childrenAt(draft, mintRawPath(parent), root),
    (node, at) => [node, at],
    (node) =>
      policy === 'stopAtVoid'
        ? isVoidElement(draft, node)
          ? 'stop'
          : undefined
        : policy?.(node)
          ? null
          : undefined
  );

const findEdgeNonVoidTextPoint = (
  draft: TxDraft,
  path: Path,
  isEnd: boolean,
  root?: string
): Point | null =>
  findEdgeTextPointIn(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    (r) => getRootChildren(draft, r),
    path,
    isEnd,
    root,
    (el) => isVoidElement(draft, el),
    undefined
  );

const removeNodeAt = (draft: TxDraft, path: Path, root?: string) => {
  const [p, i] = parentAndIndex(path);
  draft.operations.removeNodes(p, i, 1, root);
};

const isRequiredPrefixSlot = (
  draft: TxDraft,
  parent: Path,
  index: number,
  root?: string
) => {
  if (!parent.length) {
    return !root && Boolean(draft.activeSchema.rootConstraint?.prefix[index]);
  }
  const node = getNode(draft, mintRawPath(parent), root);
  return (
    isElementNode(node) &&
    Boolean(draft.activeSchema.nodes.get(node.type)?.contentPrefix?.[index])
  );
};

const pruneLeadingEmptyInline = (
  draft: TxDraft,
  containerPath: Path,
  root?: string
) => {
  for (let cur = mintRawPath(containerPath); ;) {
    const node = getNode(draft, cur, root);
    const first = isElementNode(node) ? node.children[0] : undefined;
    const firstPath = rawChild(cur, 0);
    if (
      !isElementNode(first) ||
      isVoidElement(draft, first) ||
      !isInlineElementAt(draft, firstPath, root)
    ) {
      break;
    }
    if (isEmptyDraftNode(draft, first)) {
      removeNodeAt(draft, firstPath, root);
      break;
    }
    cur = firstPath;
  }
};

const clearTableCellsInSubtree = (
  draft: TxDraft,
  path: RawPath,
  root?: string
): void => {
  const { deleteText, insertNodes, removeNodes } = draft.operations;
  const node = getNode(draft, path, root);
  if (!isElementNode(node)) return;
  if (!TABLE_CELL_TYPES.has(node.type)) {
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      clearTableCellsInSubtree(draft, rawChild(path, i), root);
    }
    return;
  }
  if (!node.children.length) return;
  if (node.children.length > 1) {
    removeNodes(path, 1, node.children.length - 1, root);
  }
  const firstPath = rawChild(path, 0);
  const first = getNode(draft, firstPath, root);
  if (!first) return;
  if (isTextNode(first)) {
    if (first.text.length) deleteText(firstPath, 0, first.text.length, root);
    return;
  }
  const isVoidOrInline = (ch: Descendant) =>
    isTextNode(ch) ||
    (isElementNode(ch) && draft.activeSchema.isInline(ch.type));
  if (
    draft.activeSchema.isVoid(first.type) ||
    TABLE_BOUNDARY_TYPES.has(first.type) ||
    first.type === 'ol' ||
    first.type === 'ul' ||
    !first.children.every(isVoidOrInline)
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
  if (
    first.children.length === 1 &&
    isTextNode(first.children[0]) &&
    !first.children[0].text
  ) {
    return;
  }
  if (first.children.length) {
    removeNodes(firstPath, 0, first.children.length, root);
  }
  insertNodes(firstPath, 0, [{ text: '' }], root);
};

/** Removes `nodePath`, prunes emptied inline ancestors up to `blockPath`, and places caret safely. */
export const removeAndSettleInline = (
  draft: TxDraft,
  nodePath: Path,
  blockPath: Path | undefined,
  root: string | undefined,
  mergeText: boolean
): Point | null => {
  const { insertNodes, removeNodes } = draft.operations;
  let [curParent, curIdx] = parentAndIndex(nodePath);
  removeNodes(curParent, curIdx, 1, root);
  const stopDepth = blockPath?.length ?? curParent.length;
  while (curParent.length > stopDepth) {
    const parentNode = getNode(draft, mintRawPath(curParent), root);
    if (!isElementNode(parentNode) || !isEmptyDraftNode(draft, parentNode)) {
      break;
    }
    [curParent, curIdx] = parentAndIndex(curParent);
    removeNodes(curParent, curIdx, 1, root);
  }
  const rawCurParent = mintRawPath(curParent);
  const parent = getNode(draft, rawCurParent, root);
  if (!isElementNode(parent)) return null;
  if (mergeText) {
    const offset = mergeTextAt(draft, rawCurParent, curIdx, root, false, true);
    if (offset !== undefined) {
      return { offset, path: rawChild(rawCurParent, curIdx - 1) };
    }
  }
  for (const [ci, isEnd] of [
    [curIdx - 1, true],
    [curIdx, false],
  ] as const) {
    const child = parent.children[ci];
    if (!child) continue;
    const childPath = rawChild(rawCurParent, ci);
    const pt = !blockPath
      ? findEdgeTextPoint(draft, childPath, isEnd, root)
      : isTextNode(child) || isInlineElementAt(draft, childPath, root)
        ? findEdgeNonVoidTextPoint(draft, childPath, isEnd, root)
        : null;
    if (pt) return pt;
  }
  const insertAt = Math.min(curIdx, parent.children.length);
  insertNodes(curParent, insertAt, [{ text: '' }], root);
  return { offset: 0, path: rawChild(rawCurParent, insertAt) };
};

export const deleteExpandedTextRange = (
  draft: TxDraft,
  rawAnchor: Point,
  rawFocus: Point,
  rawRoot?: string,
  unhangHanging = true
): Point | null => {
  const { deleteText, insertNodes, joinNodes, removeNodes } = draft.operations;
  const schema = draft.activeSchema;
  const root = normalizeRoot(rawRoot);
  const resolveEp = (pt: Point) => {
    const node = getNode(draft, mintRawPath(pt.path), root);
    return !node
      ? null
      : isTextNode(node)
        ? { offset: clampLeafOffset(pt.offset, node), path: pt.path }
        : findEdgeNonVoidTextPoint(draft, pt.path, pt.offset !== 0, root);
  };
  const anchor = resolveEp(rawAnchor);
  const focus = resolveEp(rawFocus);
  if (!anchor || !focus) return null;

  const [start, initialEnd] = orderRangePoints(anchor, focus);
  let end = initialEnd;
  if (
    (hasVoidAncestor(draft, start.path, root) ||
      hasVoidAncestor(draft, end.path, root)) &&
    pathEquals(
      findTextBlockPath(draft, start.path, root),
      findTextBlockPath(draft, end.path, root)
    )
  ) {
    return null;
  }

  if (!start.offset && !end.offset && !pathEquals(start.path, end.path)) {
    const sBlock = findTextBlockPath(draft, start.path, root);
    const eBlock = findTextBlockPath(draft, end.path, root);
    const sFirst = findEdgeNonVoidTextPoint(draft, sBlock, false, root);
    const eFirst = findEdgeNonVoidTextPoint(draft, eBlock, false, root);
    if (
      pathCompare(sBlock, eBlock) < 0 &&
      !pathIsAncestor(sBlock, eBlock) &&
      !crossesTableBoundary(draft, sBlock, eBlock, root) &&
      sFirst &&
      pathEquals(start.path, sFirst.path) &&
      eFirst &&
      pathEquals(end.path, eFirst.path)
    ) {
      if (unhangHanging) {
        const prevAdj = findAdjacentTextLeaf(draft, end.path, true, root);
        if (
          prevAdj &&
          !hasVoidAncestor(draft, prevAdj[1], root) &&
          pathCompare(start.path, prevAdj[1]) <= 0 &&
          !crossesTableBoundary(
            draft,
            sBlock,
            findTextBlockPath(draft, prevAdj[1], root),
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
          !isRequiredPrefixSlot(draft, anc, sChild, root)
        ) {
          const rawAnc = mintRawPath(anc);
          const before = childrenAt(draft, rawAnc, root).length;
          removeNodes(anc, sChild, eChild - sChild, root);
          const landingBlock = [
            ...anc,
            Math.max(
              0,
              eChild -
                Math.max(0, before - childrenAt(draft, rawAnc, root).length)
            ),
          ];
          return {
            offset: 0,
            path:
              findEdgeNonVoidTextPoint(draft, landingBlock, false, root)
                ?.path ?? start.path,
          };
        }
      }
    }
  }

  if (pathEquals(start.path, end.path)) {
    if (end.offset > start.offset) {
      deleteText(start.path, start.offset, end.offset - start.offset, root);
      const [parentPath, leafIdx] = parentAndIndex(start.path);
      const rawParentPath = mintRawPath(parentPath);
      const parent = parentPath.length
        ? getNode(draft, rawParentPath, root)
        : null;
      if (
        isElementNode(parent) &&
        isRedundantEmptyLeaf(parent, leafIdx, (_n, i) =>
          isInlineElementAt(draft, [...parentPath, i], root)
        )
      ) {
        const prev = parent.children[leafIdx - 1];
        removeNodes(parentPath, leafIdx, 1, root);
        mergeTextAt(draft, rawParentPath, leafIdx, root, false, true);
        if (leafIdx > 0) {
          const prevPath = rawChild(rawParentPath, leafIdx - 1);
          const prevNow = getNode(draft, prevPath, root);
          if (isTextNode(prevNow)) {
            return {
              offset: isTextNode(prev) ? prev.text.length : prevNow.text.length,
              path: prevPath,
            };
          }
          const edge = findEdgeNonVoidTextPoint(draft, prevPath, true, root);
          if (edge) return edge;
        }
        return (
          findEdgeNonVoidTextPoint(draft, start.path, false, root) ?? start
        );
      }
    }
    return start;
  }

  const commonLen = commonPathLength(start.path, end.path);
  if (commonLen >= start.path.length || commonLen >= end.path.length) {
    return start;
  }

  const startBlockPath = findTextBlockPath(draft, start.path, root);
  const endBlockPath = findTextBlockPath(draft, end.path, root);
  const sameBlock = pathEquals(startBlockPath, endBlockPath);
  const crossesTable =
    !sameBlock &&
    crossesTableBoundary(draft, startBlockPath, endBlockPath, root);
  const commonAncestor = start.path.slice(0, commonLen);
  const rawCommonAncestor = mintRawPath(commonAncestor);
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
    const inTable = findTableBoundaryPath(draft, parentPath, root) !== null;
    const rawPP = mintRawPath(parentPath);
    for (let idx = to - 1; idx >= from; idx -= 1) {
      const sibPath = rawChild(rawPP, idx);
      const sib = getNode(draft, sibPath, root);
      if (
        forceClearTable ||
        (inTable &&
          sib &&
          findElement([sib], (n) =>
            TABLE_BOUNDARY_TYPES.has(n.type) ? true : null
          ))
      ) {
        clearTableCellsInSubtree(draft, sibPath, root);
      } else removeNodes(parentPath, idx, 1, root);
    }
  };

  const pruneEmptyStartInline = (): Point => {
    const cand = start.path.slice(0, -1);
    return cand.length > startBlockPath.length &&
      isEmptyDraftNode(draft, getNode(draft, mintRawPath(cand), root))
      ? (removeAndSettleInline(draft, cand, startBlockPath, root, sameBlock) ??
          start)
      : start;
  };

  const trimEndpoint = ({ offset, path }: Point, fromStart: boolean) => {
    const leaf = getNode(draft, mintRawPath(path), root);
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
        fromStart
          ? childrenAt(draft, mintRawPath(parent), root).length
          : path[depth]
      );
    }
  };

  trimEndpoint(end, false);
  removeOrClearRange(
    commonAncestor,
    sChild + 1,
    eChild,
    crossesTable && findTableBoundaryPath(draft, commonAncestor, root) !== null
  );
  trimEndpoint(start, true);
  if (crossesTable) return pruneEmptyStartInline();

  if (sameBlock) {
    const rightPath = rawChild(rawCommonAncestor, sChild + 1);
    const rightNode = getNode(draft, rightPath, root);
    if (rightNode) {
      if (isElementNode(rightNode)) {
        pruneLeadingEmptyInline(draft, rightPath, root);
      }
      const rightAfter = getNode(draft, rightPath, root);
      if (rightAfter && isEmptyDraftNode(draft, rightAfter)) {
        removeNodes(commonAncestor, sChild + 1, 1, root);
      }
    }
    const result = pruneEmptyStartInline();
    const [p, i] = parentAndIndex(result.path);
    mergeTextAt(draft, mintRawPath(p), i + 1, root, true, true);
    return result;
  }

  const commonBefore = childrenAt(draft, rawCommonAncestor, root).length;
  const result = pruneEmptyStartInline();
  const survivingEndBlockPath: Path = [
    ...commonAncestor,
    sChild +
      1 -
      (commonBefore - childrenAt(draft, rawCommonAncestor, root).length),
    ...new Array<number>(Math.max(0, endBlockPath.length - commonLen - 1)).fill(
      0
    ),
  ];
  pruneLeadingEmptyInline(draft, survivingEndBlockPath, root);

  const rawStartBlockPath = mintRawPath(startBlockPath);
  const rawSurvivingEndBlockPath = mintRawPath(survivingEndBlockPath);
  const startBlock = getNode(draft, rawStartBlockPath, root);
  const endBlockAfter = getNode(draft, rawSurvivingEndBlockPath, root);
  if (
    isVoidElement(draft, endBlockAfter) &&
    !isVoidElement(draft, startBlock)
  ) {
    removeNodeAt(draft, survivingEndBlockPath, root);
    return result;
  }
  if (
    isVoidElement(draft, startBlock) &&
    !isVoidElement(draft, endBlockAfter)
  ) {
    removeNodeAt(draft, startBlockPath, root);
    return (
      findEdgeTextPoint(draft, rawStartBlockPath, false, root) ?? {
        offset: 0,
        path: rawChild(rawStartBlockPath, 0),
      }
    );
  }
  const startDef = isElementNode(startBlock)
    ? schema.nodes.get(startBlock.type)
    : undefined;
  const endDef = isElementNode(endBlockAfter)
    ? schema.nodes.get(endBlockAfter.type)
    : undefined;
  if (
    isElementNode(startBlock) &&
    isElementNode(endBlockAfter) &&
    !startDef?.isolating &&
    !endDef?.isolating &&
    !hasVoidAncestor(draft, startBlockPath, root) &&
    !hasVoidAncestor(draft, survivingEndBlockPath, root) &&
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
      isEmptyDraftNode(draft, startBlock) &&
      !isRequiredPrefixSlot(
        draft,
        commonAncestor,
        startBlockPath[commonLen],
        root
      )
    ) {
      removeNodeAt(draft, startBlockPath, root);
      return { ...result, offset: 0, path: [...startBlockPath, 0] };
    }
    const stripMarks = startPlain && !endPlain;
    const endKids: readonly Descendant[] = stripMarks
      ? endBlockAfter.children.reduce<Descendant[]>((acc, ch) => {
          const next = isTextNode(ch)
            ? {
                text: ch.text,
                ...(ch.authored ? { authored: ch.authored } : {}),
              }
            : cloneValue(ch);
          const prev = acc.at(-1);
          if (
            prev &&
            isTextNode(prev) &&
            isTextNode(next) &&
            hasSameLeafMarks(prev, next)
          ) {
            acc[acc.length - 1] = { ...prev, text: prev.text + next.text };
          } else {
            acc.push(next);
          }
          return acc;
        }, [])
      : cloneValue(endBlockAfter.children);
    const isTrivial =
      !endKids.length ||
      (endKids.length === 1 &&
        isTextNode(endKids[0]) &&
        !endKids[0].text &&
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

      removeNodeAt(draft, survivingEndBlockPath, root);
      for (
        let cur = rawParent(rawSurvivingEndBlockPath);
        cur.length > commonLen;
      ) {
        const n = getNode(draft, cur, root);
        if (
          !isElementNode(n) ||
          n.children.length > 0 ||
          TABLE_BOUNDARY_TYPES.has(n.type)
        ) {
          break;
        }
        removeNodeAt(draft, cur, root);
        cur = rawParent(cur);
      }

      if (!isTrivial) {
        const safeIdx = Math.min(
          insertIdx,
          childrenAt(draft, rawStartBlockPath, root).length
        );
        insertNodes(startBlockPath, safeIdx, endKids, root);
        mergeTextAt(draft, rawStartBlockPath, safeIdx, root, false, true);
      }
    }
  }

  if (!isTextNode(getNode(draft, mintRawPath(result.path), root))) {
    return (
      findEdgeNonVoidTextPoint(draft, startBlockPath, false, root) ?? result
    );
  }
  return result;
};

export const deleteAtPoint = (
  draft: TxDraft,
  targetPt: Point,
  targetRoot: string | undefined,
  updateSelection: boolean,
  opts?: Record<string, unknown>
): void => {
  const { deleteText } = draft.operations;
  const schema = draft.activeSchema;
  const setSel = (pt: Point | null) => {
    if (updateSelection && pt) {
      draft.txHandle.setSelection({
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...optRoot(targetRoot),
      });
    }
  };
  const rawDist = opts?.distance;
  const distance =
    isNumber(rawDist) && Number.isFinite(rawDist) && rawDist >= 1
      ? Math.floor(rawDist)
      : 1;
  const leaf = getNode(draft, mintRawPath(targetPt.path), targetRoot);
  if (!leaf) return;
  if (!isTextNode(leaf) || hasVoidAncestor(draft, targetPt.path, targetRoot)) {
    const voidPath = findAncestorPath(
      draft,
      targetPt.path,
      targetRoot,
      (n) => schema.isInline(n.type) && schema.isVoid(n.type)
    );
    if (voidPath) {
      setSel(
        removeAndSettleInline(
          draft,
          voidPath,
          findTextBlockPath(draft, voidPath, targetRoot),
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
  const stepLen = (text: string, start: number): number => {
    const len = isBackward ? start : text.length - start;
    if (!len) return 0;
    if (unit === 'block' || unit === 'line') return len;
    let cursor = start;
    if (unit === 'word') {
      const dir = isBackward ? -1 : 1;
      const skip = (ws: boolean) => {
        while (
          (isBackward ? cursor > 0 : cursor < text.length) &&
          /\s/.test(text[isBackward ? cursor - 1 : cursor]) === ws
        ) {
          cursor += dir;
        }
      };
      for (let d = 0; d < distance; d += 1) {
        skip(true);
        skip(false);
      }
      return Math.max(
        graphemeStep(text, start, !isBackward),
        Math.abs(cursor - start)
      );
    }
    for (let d = 0; d < distance; d += 1) {
      const step = graphemeStep(text, cursor, !isBackward);
      if (!step) break;
      cursor += isBackward ? -step : step;
    }
    return Math.abs(cursor - start);
  };
  const avail = isBackward
    ? anchorPt.offset
    : leaf.text.length - anchorPt.offset;
  if (avail > 0) {
    const delLen = stepLen(leaf.text, anchorPt.offset);
    const delStart = isBackward ? anchorPt.offset - delLen : anchorPt.offset;
    deleteText(anchorPt.path, delStart, delLen, targetRoot);
    if (isBackward) setSel({ offset: delStart, path: anchorPt.path });
    return;
  }

  const curBlockPath = findTextBlockPath(draft, anchorPt.path, targetRoot);
  const hit = findAdjacentNode<Path>(
    anchorPt.path,
    isBackward,
    (parent) => childrenAt(draft, mintRawPath(parent), targetRoot),
    (node) => (node.text.length > 0 ? 'stop' : null),
    (node, path) =>
      isInlineElementAt(draft, path, targetRoot)
        ? isVoidElement(draft, node)
          ? path
          : undefined
        : 'stop',
    curBlockPath.length
  );
  if (hit) {
    setSel(removeAndSettleInline(draft, hit, curBlockPath, targetRoot, true));
    return;
  }

  const adj = findAdjacentTextLeaf(
    draft,
    anchorPt.path,
    isBackward,
    targetRoot,
    'stopAtVoid'
  );
  if (!adj) return;
  const [adjLeaf, adjPath] = adj;
  const adjBlockPath = findTextBlockPath(draft, adjPath, targetRoot);
  const sameBlock = pathEquals(curBlockPath, adjBlockPath);
  if (
    !sameBlock &&
    ([curBlockPath, adjBlockPath].some((p) => {
      const n = getNode(draft, mintRawPath(p), targetRoot);
      return isElementNode(n) && schema.nodes.get(n.type)?.isolating;
    }) ||
      crossesTableBoundary(draft, curBlockPath, adjBlockPath, targetRoot))
  ) {
    return;
  }
  const adjEdge = isBackward ? adjLeaf.text.length : 0;
  const count = sameBlock ? stepLen(adjLeaf.text, adjEdge) : 0;
  setSel(
    deleteExpandedTextRange(
      draft,
      anchorPt,
      {
        offset: isBackward ? adjEdge - count : count,
        path: adjPath,
      },
      targetRoot,
      false
    )
  );
};
