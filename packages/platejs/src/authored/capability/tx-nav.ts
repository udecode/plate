import {
  applyStepsToValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  sameValue,
  type Selection,
  type TextNode,
} from '../../core';
import { normalizeRoot } from '../../core/step-validate';
import {
  getAuthoredEntries,
  isStruckNode,
  isTableElement,
  isVoidElementLike,
  sameAllLeafProps,
} from '../node-helpers';
import { readSuggestionsFromValue } from '../projection';
import { collectAllInlineAuthored } from '../review/inline';
import { activeViewAuthored, emitRefusal, getHostEditor } from './session';
import { type AuthoredTxContext, recordTextDelete } from './tx-context';

export const getSiblingsAtParent = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  parentPath: Path,
  docRoot: string | undefined
): readonly Descendant[] => {
  if (parentPath.length === 0) {
    return docRoot && doc.roots && Object.hasOwn(doc.roots, docRoot)
      ? doc.roots[docRoot]
      : doc.children;
  }
  const parent = getNodeAtDoc(doc, parentPath, docRoot);
  return parent && isElementNode(parent) ? parent.children : [];
};

export const findNearestLiveBlockBefore = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const startIdx = (blockPath.at(-1) ?? 0) - 1;
  const siblings = getSiblingsAtParent(ctx, doc, parentPath, docRoot);
  for (let i = startIdx; i >= 0; i -= 1) {
    const sib = siblings[i];
    if (isElementNode(sib) && !isStruckNode(sib)) {
      if (isVoidElementLike(getHostEditor(ctx.session), sib)) return null;
      return [...parentPath, i];
    }
  }
  return null;
};

export const findNearestLiveBlockAfter = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  blockPath: Path,
  docRoot: string | undefined
): Path | null => {
  if (blockPath.length === 0) return null;
  const parentPath = blockPath.slice(0, -1);
  const startIdx = (blockPath.at(-1) ?? 0) + 1;
  const siblings = getSiblingsAtParent(ctx, doc, parentPath, docRoot);
  for (let i = startIdx; i < siblings.length; i += 1) {
    const sib = siblings[i];
    if (
      isElementNode(sib) &&
      !isStruckNode(sib) &&
      !isVoidElementLike(getHostEditor(ctx.session), sib)
    ) {
      return [...parentPath, i];
    }
  }
  return null;
};

export const findNearestLiveLeafInParent = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  parentPath: Path,
  fromIdx: number,
  direction: -1 | 1,
  docRoot: string | undefined
): { readonly leaf: TextNode; readonly path: Path } | null => {
  const parent = getNodeAtDoc(doc, parentPath, docRoot);
  if (!parent || !isElementNode(parent)) return null;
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
        if (n && isTextNode(n) && !isStruckNode(n) && n.text.length > 0) {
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

export const comparePaths = (a: Path, b: Path): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
};

export const findFirstTextPath = (
  nodes: readonly Descendant[],
  prefix: readonly number[] = []
): Path | null => {
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    const path = [...prefix, i];
    if (isTextNode(cur)) return path;
    if (isElementNode(cur)) {
      const hit = findFirstTextPath(cur.children, path);
      if (hit) return hit;
    }
  }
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
    const curVal = applyStepsToValue(ctx.session.host.getValue(), ctx.tx.steps);
    const node = getNodeAtDoc(curVal, at as Path, optRoot);
    if (node && isTextNode(node)) {
      return {
        offset: node.text.length,
        path: at as Path,
        root: optRoot,
      };
    }
    if (node && isElementNode(node)) {
      const leafPath = findFirstTextPath(node.children, at as Path);
      if (leafPath) {
        const leaf = getNodeAtDoc(curVal, leafPath, optRoot);
        return {
          offset: leaf && isTextNode(leaf) ? leaf.text.length : 0,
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
  const cmp = comparePaths(anchor.path, focus.path);
  const ordered = cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset);
  const start = ordered ? anchor : focus;
  const end = ordered ? focus : anchor;
  if (pathEquals(start.path, end.path)) {
    const len = Math.max(0, end.offset - start.offset);
    if (len > 0) {
      recordTextDelete(ctx, start.path, start.offset, len, root);
    }
    return start;
  }
  const curVal = applyStepsToValue(ctx.session.host.getValue(), ctx.tx.steps);
  const startLeaf = getNodeAtDoc(curVal, start.path, root);
  if (startLeaf && isTextNode(startLeaf)) {
    const tail = Math.max(0, startLeaf.text.length - start.offset);
    if (tail > 0) {
      recordTextDelete(ctx, start.path, start.offset, tail, root);
    }
  }
  if (end.offset > 0) {
    recordTextDelete(ctx, end.path, 0, end.offset, root);
  }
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
  if (!sel || sel.kind !== 'text') return false;
  if (
    !pathEquals(sel.anchor.path, sel.focus.path) ||
    sel.anchor.offset !== sel.focus.offset
  ) {
    return false;
  }
  const cmp = comparePaths(path, sel.anchor.path);
  if (cmp > 0) return true;
  if (cmp < 0) return false;
  return offset >= sel.anchor.offset;
};

export const recordInlineDeleteRedirect = (
  ctx: AuthoredTxContext,
  prePath: Path,
  preOffset: number,
  root: string | undefined,
  afterStruck: Point
): void => {
  ctx.lastInlineDeleteRedirect = {
    afterStruck,
    preOffset,
    prePath,
    root,
  };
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
  const curDoc = ctx.tx.getValue();
  const parent = getNodeAtDoc(curDoc, parentPath, root);
  if (!parent || !isElementNode(parent)) return curCaret;
  const tryMergePair = (leftIdx: number): boolean => {
    const pNode = getNodeAtDoc(ctx.tx.getValue(), parentPath, root);
    if (!pNode || !isElementNode(pNode)) return false;
    if (leftIdx < 0 || leftIdx + 1 >= pNode.children.length) {
      return false;
    }
    const left = pNode.children[leftIdx];
    const right = pNode.children[leftIdx + 1];
    if (
      !left ||
      !right ||
      !isTextNode(left) ||
      !isTextNode(right) ||
      !sameAllLeafProps(left, right)
    ) {
      return false;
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
        curCaret = {
          offset: leftLen + curCaret.offset,
          path: leftPath,
        };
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
    return true;
  };
  // Merge right neighbor first, then left neighbor.
  tryMergePair(aroundIdx);
  if (aroundIdx > 0) tryMergePair(aroundIdx - 1);
  return curCaret;
};

export const samePropsObj = (
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean => {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) return false;
  }
  return true;
};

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
    if (
      cand &&
      isElementNode(cand) &&
      !editorInst?.state.schema.isInline(cand.type) &&
      cand.type !== 'link' &&
      cand.type !== 'a'
    ) {
      return candPath;
    }
  }
  return leafPath.slice(0, 1);
};

export const findLastTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => {
  const node = getNodeAtDoc(doc, targetPath, root);
  if (!node) return null;
  if (isTextNode(node)) {
    return { offset: node.text.length, path: targetPath };
  }
  if (isVoidElementLike(getHostEditor(ctx.session), node)) return null;
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const hit = findLastTextPoint(ctx, doc, [...targetPath, i], root);
    if (hit) return hit;
  }
  return null;
};

export const findFirstTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => {
  const node = getNodeAtDoc(doc, targetPath, root);
  if (!node) return null;
  if (isTextNode(node)) return { offset: 0, path: targetPath };
  if (isVoidElementLike(getHostEditor(ctx.session), node)) return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const hit = findFirstTextPoint(ctx, doc, [...targetPath, i], root);
    if (hit) return hit;
  }
  return null;
};

export const isInlineElementNode = (
  ctx: AuthoredTxContext,
  node: Descendant
): boolean => {
  if (!isElementNode(node)) return false;
  return (
    Boolean(getHostEditor(ctx.session)?.state.schema.isInline(node.type)) ||
    node.type === 'link' ||
    node.type === 'a'
  );
};

export const isBlockEmptyPlain = (block: ElementNode): boolean =>
  block.children.length === 1 &&
  isTextNode(block.children[0]) &&
  block.children[0].text.length === 0;

export const isPathPrefix = (prefix: Path, target: Path): boolean =>
  prefix.length <= target.length && prefix.every((seg, i) => target[i] === seg);

export const findLastNonStruckTextPoint = (
  ctx: AuthoredTxContext,
  doc: DocumentValue,
  targetPath: Path,
  root?: string
): Point | null => {
  const node = getNodeAtDoc(doc, targetPath, root);
  if (!node) return null;
  if (isTextNode(node)) {
    return isStruckNode(node)
      ? null
      : { offset: node.text.length, path: targetPath };
  }
  if (
    isVoidElementLike(getHostEditor(ctx.session), node) ||
    isStruckNode(node)
  ) {
    return null;
  }
  for (let i = node.children.length - 1; i >= 0; i -= 1) {
    const hit = findLastNonStruckTextPoint(ctx, doc, [...targetPath, i], root);
    if (hit) return hit;
  }
  return null;
};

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
    const kept = entries.filter((m) => m.kind !== 'delete');
    ctx.origSetNodeProps(
      nodePath,
      { authored: kept.length > 0 ? kept : undefined },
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
    ctx.txInitialSel?.kind !== 'text' ||
    !pathEquals(ctx.txInitialSel.anchor.path, ctx.txInitialSel.focus.path) ||
    ctx.txInitialSel.anchor.offset !== 0
  ) {
    return null;
  }
  const selRoot = normalizeRoot(ctx.txInitialSel.root);
  if (selRoot !== docRoot) return null;
  const containerPath = parentPath.slice(0, -1);
  const containerParentPath = containerPath.slice(0, -1);
  const containerIdx = containerPath.at(-1) ?? -1;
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
  const edInst = getHostEditor(ctx.session);
  const containerIsBlockContainer = Boolean(
    containerNode &&
    isElementNode(containerNode) &&
    !isStruckNode(containerNode) &&
    containerNode.children.length > 0 &&
    parentPath.at(-1) === containerNode.children.length - 1 &&
    !isVoidElementLike(edInst, containerNode) &&
    !isTableElement(containerNode) &&
    containerNode.children.every(
      (c) => isElementNode(c) && !edInst?.state.schema.isInline(c.type)
    )
  );
  if (
    containerIsBlockContainer &&
    curBlock &&
    isElementNode(curBlock) &&
    curFirstPt &&
    pathEquals(ctx.txInitialSel.anchor.path, curFirstPt.path) &&
    curBlockPath.length === containerPath.length &&
    pathEquals(curBlockPath.slice(0, -1), containerParentPath) &&
    curBlockPath.at(-1) === containerIdx + 1 &&
    matchesBlockContent(curBlock)
  ) {
    return curBlockPath;
  }
  return null;
};
