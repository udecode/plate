import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Selection,
  type TextNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import { GRID_DELETED_MESSAGE } from '../contracts';
import {
  findFirstTextPath,
  getAuthoredEntries,
  getChildrenAt,
  getSelectionRoot,
  isBlockContainerElement,
  isCollapsedTextSel,
  isInlineOrLinkType,
  isPathPrefix,
  isStruckNode,
  isTableElement,
  isVoidElementLike,
  orderRangePoints,
  sameAllLeafProps,
  samePropsObj,
} from '../node-helpers';
import { readSuggestionsFromValue } from '../projection';
import { collectAllInlineAuthored } from '../review/inline';
import { activeViewAuthored, emitRefusal, getHostEditor } from './session';
import {
  type AuthoredTxContext,
  emitGridRefusal,
  recordTextDelete,
  setAuthoredEntries,
} from './tx-context';

export {
  findFirstTextPath,
  getSelectionRoot,
  isCollapsedTextSel,
  isPathPrefix,
  orderRangePoints,
  samePropsObj,
};

export const getSiblingsAtParent = (
  _ctx: AuthoredTxContext,
  doc: DocumentValue,
  parentPath: Path,
  docRoot: string | undefined
): readonly Descendant[] => getChildrenAt(doc, parentPath, docRoot);

export const findStruckTableBefore = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  parentPath: Path,
  blockIdx: number,
  docRoot: string | undefined
): boolean => {
  const siblings = getChildrenAt(doc, parentPath, docRoot);
  for (let scan = blockIdx - 1; scan >= 0; scan -= 1) {
    const sib = siblings[scan];
    if (!isElementNode(sib)) break;
    if (isTableElement(sib)) {
      if (isStruckNode(sib)) {
        emitGridRefusal(ctx, GRID_DELETED_MESSAGE);
        return true;
      }
      break;
    }
    if (!isStruckNode(sib)) break;
  }
  return false;
};

const findNearestLiveBlock = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined,
  dir: -1 | 1
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const siblings = getChildrenAt(doc, parentPath, docRoot);
  for (
    let i = (blockPath.at(-1) ?? 0) + dir;
    i >= 0 && i < siblings.length;
    i += dir
  ) {
    const sib = siblings[i];
    if (isElementNode(sib) && !isStruckNode(sib)) {
      if (isVoidElementLike(getHostEditor(ctx.session), sib)) {
        if (dir < 0) return null;
        continue;
      }
      return [...parentPath, i];
    }
  }
  return null;
};

export const findNearestLiveBlockBefore = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined
): Path | null => findNearestLiveBlock(ctx, doc, blockPath, docRoot, -1);

export const findNearestLiveBlockAfter = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined
): Path | null => findNearestLiveBlock(ctx, doc, blockPath, docRoot, 1);

export const findNearestLiveLeafInParent = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  parentPath: Path,
  fromIdx: number,
  direction: -1 | 1,
  docRoot: string | undefined
): { readonly leaf: TextNode; readonly path: Path } | null => {
  const parent = getNodeAtDoc(doc, parentPath, docRoot);
  if (!isElementNode(parent)) return null;
  for (
    let i = fromIdx + direction;
    i >= 0 && i < parent.children.length;
    i += direction
  ) {
    const child = parent.children[i];
    if (isTextNode(child) && !isStruckNode(child) && child.text.length > 0) {
      return { leaf: child, path: [...parentPath, i] };
    }
    if (
      isElementNode(child) &&
      !isStruckNode(child) &&
      !isVoidElementLike(getHostEditor(ctx.session), child)
    ) {
      const hit =
        direction < 0
          ? findLastNonStruckTextPoint(ctx, doc, [...parentPath, i], docRoot)
          : findFirstTextPoint(ctx, doc, [...parentPath, i], docRoot);
      if (hit) {
        const n = getNodeAtDoc(doc, hit.path, docRoot);
        if (isTextNode(n) && !isStruckNode(n) && n.text.length > 0) {
          return { leaf: n, path: hit.path };
        }
      }
    }
  }
  return null;
};

export const refuseSingleTextEdit = (ctx: AuthoredTxContext): null => {
  emitRefusal(ctx.session, {
    code: 'unrepresentable',
    message: 'Cannot suggest edits inside an element that holds one text node.',
    reasons: ['single-text-element'],
  });
  const curSel = ctx.tx.selection();
  if (curSel) ctx.redirectedSelection = curSel;
  return null;
};

export const resolvePointFromAt = (
  ctx: AuthoredTxContext,
  at: unknown,
  optRoot?: string
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null => {
  if (Array.isArray(at)) {
    const curVal = ctx.tx.getValue();
    const node = getNodeAtDoc(curVal, at as Path, optRoot);
    if (isTextNode(node)) {
      return { offset: node.text.length, path: at as Path, root: optRoot };
    }
    if (isElementNode(node)) {
      const leafPath = findFirstTextPath(node.children, at as Path);
      if (leafPath) {
        const leaf = getNodeAtDoc(curVal, leafPath, optRoot);
        return {
          offset: isTextNode(leaf) ? leaf.text.length : 0,
          path: leafPath,
          root: optRoot,
        };
      }
    }
    return null;
  }
  if (at && typeof at === 'object') {
    const rec = at as Record<string, unknown>;
    const root = typeof rec.root === 'string' ? rec.root : optRoot;
    if (Array.isArray(rec.path) && typeof rec.offset === 'number') {
      return { offset: rec.offset, path: rec.path as Path, root };
    }
    if (rec.anchor && typeof rec.anchor === 'object') {
      const anchor = rec.anchor as { offset?: number; path?: Path };
      if (Array.isArray(anchor.path) && typeof anchor.offset === 'number') {
        return { offset: anchor.offset, path: anchor.path, root };
      }
    }
  }
  return null;
};

export const recordExpandedRangeDelete = (
  ctx: AuthoredTxContext,
  anchor: { readonly offset: number; readonly path: Path },
  focus: { readonly offset: number; readonly path: Path },
  root?: string
): { readonly offset: number; readonly path: Path } => {
  const [start, end] = orderRangePoints(anchor, focus);
  if (pathEquals(start.path, end.path)) {
    const len = Math.max(0, end.offset - start.offset);
    if (len > 0) recordTextDelete(ctx, start.path, start.offset, len, root);
    return start;
  }
  const startLeaf = getNodeAtDoc(ctx.tx.getValue(), start.path, root);
  if (isTextNode(startLeaf)) {
    const tail = Math.max(0, startLeaf.text.length - start.offset);
    if (tail > 0) recordTextDelete(ctx, start.path, start.offset, tail, root);
  }
  if (end.offset > 0) recordTextDelete(ctx, end.path, 0, end.offset, root);
  return start;
};

export const isInlineReviewMode = (ctx: AuthoredTxContext): boolean => {
  if (ctx.txProposeActive) return true;
  if (activeViewAuthored(ctx.session)?.intent === 'propose') return true;
  if (ctx.session.options.inlineReview === false) return false;
  if (ctx.session.state.viewMode !== 'raw') return false;
  if (ctx.session.options.inlineReview === true) return true;
  const curDoc = ctx.tx.getValue();
  if (collectAllInlineAuthored(curDoc).length > 0) return true;
  if (ctx.session.options.mode === 'suggesting') return false;
  return readSuggestionsFromValue(curDoc).length === 0;
};

export const isForwardDeleteFromSelection = (
  path: Path,
  offset: number,
  sel: Selection | null
): boolean => {
  if (!isCollapsedTextSel(sel)) return false;
  const cmp = pathCompare(path, sel.anchor.path);
  return cmp !== 0 ? cmp > 0 : offset >= sel.anchor.offset;
};

export const recordInlineDeleteRedirect = (
  ctx: AuthoredTxContext,
  prePath: Path,
  preOffset: number,
  root: string | undefined,
  afterStruck: Point
): void => {
  ctx.lastInlineDeleteRedirect = { afterStruck, preOffset, prePath, root };
};

export const resolvePostDeleteInsertPoint = (
  ctx: AuthoredTxContext,
  path: Path,
  offset: number,
  root: string | undefined
): { readonly offset: number; readonly path: Path } => {
  const pending = ctx.lastInlineDeleteRedirect;
  ctx.lastInlineDeleteRedirect = null;
  if (
    pending &&
    pending.root === normalizeRoot(root) &&
    pathEquals(pending.prePath, path) &&
    pending.preOffset === offset
  ) {
    return pending.afterStruck;
  }
  return { offset, path };
};

export const mergeAdjacentEqualTextLeaves = (
  ctx: AuthoredTxContext,
  parentPath: Path,
  aroundIdx: number,
  root?: string,
  caret?: Point
): Point | undefined => {
  let curCaret = caret;
  const tryMergePair = (leftIdx: number): void => {
    const pNode = getNodeAtDoc(ctx.tx.getValue(), parentPath, root);
    if (
      !isElementNode(pNode) ||
      leftIdx < 0 ||
      leftIdx + 1 >= pNode.children.length
    ) {
      return;
    }
    const left = pNode.children[leftIdx];
    const right = pNode.children[leftIdx + 1];
    if (
      !isTextNode(left) ||
      !isTextNode(right) ||
      !sameAllLeafProps(left, right)
    ) {
      return;
    }
    const leftLen = left.text.length;
    const leftPath = [...parentPath, leftIdx];
    const rightPath = [...parentPath, leftIdx + 1];
    if (right.text.length > 0) {
      ctx.origInsertText(leftPath, leftLen, right.text, root);
    }
    ctx.origRemoveNodes(parentPath, leftIdx + 1, 1, root);
    if (curCaret) {
      if (pathEquals(curCaret.path, rightPath)) {
        curCaret = { offset: leftLen + curCaret.offset, path: leftPath };
      } else if (
        curCaret.path.length === parentPath.length + 1 &&
        pathEquals(curCaret.path.slice(0, -1), parentPath) &&
        (curCaret.path.at(-1) ?? 0) > leftIdx + 1
      ) {
        curCaret = {
          offset: curCaret.offset,
          path: [...parentPath, (curCaret.path.at(-1) ?? 0) - 1],
        };
      }
    }
  };
  tryMergePair(aroundIdx);
  if (aroundIdx > 0) tryMergePair(aroundIdx - 1);
  return curCaret;
};

export const findLiveEndPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null =>
  findLastNonStruckTextPoint(ctx, doc, targetPath, root) ??
  findLastTextPoint(ctx, doc, targetPath, root);

export const findBlockAncestorPath = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  leafPath: Path,
  root?: string
): Path => {
  const editorInst = getHostEditor(ctx.session);
  for (let len = leafPath.length - 1; len >= 1; len -= 1) {
    const candPath = leafPath.slice(0, len);
    const cand = getNodeAtDoc(doc, candPath, root);
    if (isElementNode(cand) && !isInlineOrLinkType(editorInst, cand.type)) {
      return candPath;
    }
  }
  return leafPath.slice(0, 1);
};

const findEdgeTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root: string | undefined,
  fromEnd: boolean,
  skipStruck = false
): Point | null => {
  const node = getNodeAtDoc(doc, targetPath, root);
  if (!node || (skipStruck && isStruckNode(node))) return null;
  if (isTextNode(node)) {
    return { offset: fromEnd ? node.text.length : 0, path: targetPath };
  }
  if (isVoidElementLike(getHostEditor(ctx.session), node)) return null;
  const start = fromEnd ? node.children.length - 1 : 0;
  const step = fromEnd ? -1 : 1;
  for (let i = start; i >= 0 && i < node.children.length; i += step) {
    const hit = findEdgeTextPoint(
      ctx,
      doc,
      [...targetPath, i],
      root,
      fromEnd,
      skipStruck
    );
    if (hit) return hit;
  }
  return null;
};

export const findLastTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => findEdgeTextPoint(ctx, doc, targetPath, root, true, false);

export const findFirstTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => findEdgeTextPoint(ctx, doc, targetPath, root, false, false);

export const findLastNonStruckTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => findEdgeTextPoint(ctx, doc, targetPath, root, true, true);

export const isInlineElementNode = (
  ctx: AuthoredTxContext,
  node: Descendant
): boolean =>
  isElementNode(node) &&
  isInlineOrLinkType(getHostEditor(ctx.session), node.type);

export const stripDeleteMarksInSubtree = (
  ctx: AuthoredTxContext,
  nodePath: Path,
  docRoot: string | undefined
): void => {
  const cur = getNodeAtDoc(ctx.tx.getValue(), nodePath, docRoot);
  if (!cur) return;
  if (isTextNode(cur)) {
    const entries = getAuthoredEntries(cur);
    if (!entries.some((m) => m.kind === 'delete')) return;
    setAuthoredEntries(
      ctx,
      nodePath,
      entries.filter((m) => m.kind !== 'delete'),
      docRoot
    );
    if (nodePath.length > 1) {
      mergeAdjacentEqualTextLeaves(
        ctx,
        nodePath.slice(0, -1),
        nodePath.at(-1) ?? 0,
        docRoot
      );
    }
    return;
  }
  if (isElementNode(cur)) {
    for (let i = cur.children.length - 1; i >= 0; i -= 1) {
      stripDeleteMarksInSubtree(ctx, [...nodePath, i], docRoot);
    }
  }
};

export const detectCrossContainerBackwardJoin = (
  ctx: AuthoredTxContext,
  docBefore: DocumentValue,
  parentPath: Path,
  docRoot: string | undefined,
  matchesBlockContent: (curBlock: ElementNode) => boolean
): Path | null => {
  if (
    ctx.isPaste ||
    parentPath.length < 2 ||
    !isCollapsedTextSel(ctx.txInitialSel) ||
    ctx.txInitialSel.anchor.offset !== 0 ||
    normalizeRoot(ctx.txInitialSel.root) !== docRoot
  ) {
    return null;
  }
  const containerPath = parentPath.slice(0, -1);
  const containerNode = getNodeAtDoc(docBefore, containerPath, docRoot);
  const curBlockPath = findBlockAncestorPath(
    ctx,
    docBefore,
    ctx.txInitialSel.anchor.path,
    docRoot
  );
  const curBlock = getNodeAtDoc(docBefore, curBlockPath, docRoot);
  const curFirstPt = curBlock
    ? findFirstTextPoint(ctx, docBefore, curBlockPath, docRoot)
    : null;
  if (
    isElementNode(containerNode) &&
    !isStruckNode(containerNode) &&
    parentPath.at(-1) === containerNode.children.length - 1 &&
    isBlockContainerElement(getHostEditor(ctx.session), containerNode) &&
    isElementNode(curBlock) &&
    curFirstPt &&
    pathEquals(ctx.txInitialSel.anchor.path, curFirstPt.path) &&
    curBlockPath.length === containerPath.length &&
    pathEquals(curBlockPath.slice(0, -1), containerPath.slice(0, -1)) &&
    curBlockPath.at(-1) === (containerPath.at(-1) ?? -1) + 1 &&
    matchesBlockContent(curBlock)
  ) {
    return curBlockPath;
  }
  return null;
};
