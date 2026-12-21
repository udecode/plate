import { pathCompare, sameValue } from '../clone';
import { collectNodeText } from '../node-query';
import { isInline } from '../repair';
import { TABLE_BOUNDARY_TYPES } from '../selected-cells';
import { normalizeRoot } from '../step-validate';
import {
  createTxDeleteHelpers,
  isRangeExpanded,
  orderRangePoints,
} from '../tx-delete';
import {
  isSetContentRoot,
  getNode,
  getRootChildren,
  childrenAt,
  findEdgeTextPoint,
  insertNodes,
  removeNodes,
  setNodeProps,
  splitLeaf,
} from '../tx-operations';
import type { TxDraft } from '../tx-types';
import { copyOwnSafeProps, parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  type Path,
  type Point,
  isElementNode,
  isTextNode,
} from '../types';
import { mergeAdjacentEqualMarkLeaves, coalesceAdjacentLeaves } from './marks';
import { nodesBlock, nodesRemove, nodesUnwrap } from './nodes';
import { pointsAfter } from './points';
import {
  isNonEditableElement,
  setCollapsedSelection,
  selectEdge,
} from './selection';

const isTableElementType = (draft: TxDraft, type: string): boolean =>
  type === 'table_grid' || TABLE_BOUNDARY_TYPES.has(type);

export const coversWholeRoot = (
  draft: TxDraft,
  anchor: Point,
  focus: Point,
  root?: string
): boolean => {
  const normRoot = normalizeRoot(root);
  // Clearing all text in a set still leaves its members in place.
  if (isSetContentRoot(draft, normRoot)) return false;
  const rootChildren = getRootChildren(draft, normRoot);
  if (rootChildren.length === 0) return false;
  const firstTop = rootChildren[0];
  if (
    firstTop &&
    isElementNode(firstTop) &&
    draft.activeSchema.isVoid(firstTop.type)
  ) {
    return false;
  }
  const [start, end] = orderRangePoints(anchor, focus);
  const firstPt = findEdgeTextPoint(draft, [], false, normRoot);
  const lastPt = findEdgeTextPoint(draft, [], true, normRoot);
  if (!firstPt || !lastPt) return false;
  return (
    pathCompare(start.path, firstPt.path) === 0 &&
    start.offset === 0 &&
    pathCompare(end.path, lastPt.path) === 0 &&
    end.offset >= lastPt.offset
  );
};

export const resetWholeRootBlock = (draft: TxDraft, root?: string): void => {
  const normRoot = normalizeRoot(root);
  const defaultType =
    draft.activeSchema.identity().kind === 'named' &&
    draft.activeSchema.element('paragraph') === undefined &&
    draft.activeSchema.element('p') !== undefined
      ? 'p'
      : 'paragraph';
  const currentChildren = getRootChildren(draft, normRoot);
  if (
    currentChildren.some(
      (child) => isElementNode(child) && isTableElementType(draft, child.type)
    ) &&
    currentChildren.every((child) => collectNodeText(child).length === 0)
  ) {
    removeNodes(draft, [], 0, currentChildren.length, normRoot);
    insertNodes(
      draft,
      [],
      0,
      [{ children: [{ text: '' }], type: defaultType }],
      normRoot
    );
    setCollapsedSelection(draft, { offset: 0, path: [0, 0] }, normRoot);
    return;
  }
  if (getRootChildren(draft, normRoot).length !== 1) return;
  while (true) {
    const top = getNode(draft, [0], normRoot);
    if (
      !top ||
      !isElementNode(top) ||
      draft.activeSchema.isVoid(top.type) ||
      isTableElementType(draft, top.type) ||
      top.children.length !== 1 ||
      !isElementNode(top.children[0]) ||
      draft.activeSchema.isInline(top.children[0].type) ||
      draft.activeSchema.isVoid(top.children[0].type)
    ) {
      break;
    }
    nodesUnwrap(draft.txHandle, { at: [0], root: normRoot });
  }
  const kept = getNode(draft, [0], normRoot);
  if (
    kept &&
    isElementNode(kept) &&
    !draft.activeSchema.isVoid(kept.type) &&
    !isTableElementType(draft, kept.type) &&
    kept.children.every((c) => isTextNode(c) && c.text.length === 0)
  ) {
    const patch: Record<string, unknown> = {};
    if (kept.type !== defaultType) {
      patch.type = defaultType;
    }
    for (const k of Object.keys(kept)) {
      if (k !== 'children' && k !== 'id' && k !== 'type') {
        patch[k] = undefined;
      }
    }
    if (Object.keys(patch).length > 0) {
      setNodeProps(draft, [0], patch, normRoot);
    }
  }
  if (draft.curSel === null) {
    const startPt = findEdgeTextPoint(draft, [0], false, normRoot);
    if (startPt) setCollapsedSelection(draft, startPt, normRoot);
  }
};

const getEmptyEditableInlinePathAtPoint = (
  draft: TxDraft,
  at: Point,
  root?: string
): Path | null => {
  if (at.offset !== 0 || at.path.length < 2) return null;
  const normRoot = normalizeRoot(root);
  const leaf = getNode(draft, at.path, normRoot);
  if (!isTextNode(leaf) || leaf.text.length > 0) return null;
  const parentPath = at.path.slice(0, -1);
  const parent = getNode(draft, parentPath, normRoot);
  if (!isElementNode(parent)) return null;
  if (
    !draft.activeSchema.isInline(parent.type) ||
    draft.activeSchema.isVoid(parent.type) ||
    isNonEditableElement(draft, parent.type)
  ) {
    return null;
  }
  return collectNodeText(parent).length === 0 ? parentPath : null;
};

export const deleteEmptyInline = (
  draft: TxDraft,
  pt: Point,
  root?: string
): boolean => {
  const path = getEmptyEditableInlinePathAtPoint(draft, pt, root);
  if (!path) return false;
  const next = deletion(draft).removeAndSettleInline(
    path,
    undefined,
    root,
    true
  );
  if (next) setCollapsedSelection(draft, next, root);
  return true;
};

export const moveExpandedInlineEdgeDeleteOutside = (
  draft: TxDraft,
  anchor: Point,
  focus: Point,
  landed: Point,
  root?: string
): Point => {
  if (!isRangeExpanded(anchor, focus) || landed.path.length < 2) {
    return landed;
  }
  const normRoot = normalizeRoot(root);
  const [start, end] = orderRangePoints(anchor, focus);
  const parentPath = landed.path.slice(0, -1);
  if (
    pathCompare(start.path.slice(0, -1), parentPath) !== 0 ||
    pathCompare(end.path.slice(0, -1), parentPath) !== 0
  ) {
    return landed;
  }
  const parent = getNode(draft, parentPath, normRoot);
  if (!isInline(draft, parent) || draft.activeSchema.isVoid(parent.type)) {
    return landed;
  }
  const remainingText = collectNodeText(parent);
  if (remainingText.length === 0) return landed;
  const [grandParentPath, inlineIdx] = parentAndIndex(parentPath);
  const before = start.offset === 0 && inlineIdx > 0;
  const after =
    end.offset > start.offset && start.offset >= remainingText.length;
  if (before || after) {
    const edge = findEdgeTextPoint(draft, parentPath, after, normRoot);
    if (edge && !isRangeExpanded(landed, edge)) {
      const path = [...grandParentPath, inlineIdx + (after ? 1 : -1)];
      const sibling = getNode(draft, path, normRoot);
      if (isTextNode(sibling)) {
        return { offset: after ? 0 : sibling.text.length, path };
      }
    }
  }
  return landed;
};

export const beginSuggestion = (draft: TxDraft) => {
  if (draft.txTags?.has('authored:propose')) return true;
  if (!draft.params.isSuggesting?.()) return false;
  draft.txHandle.authored?.propose?.();
  return true;
};

export const splitForInsertion = (
  draft: TxDraft,
  pt: Point,
  root?: string
): number => {
  const index = pt.path.at(-1) ?? 0;
  const leaf = getNode(draft, pt.path, root);
  if (!isTextNode(leaf) || !leaf.text.length || !(pt.offset > 0)) {
    return index;
  }
  if (pt.offset < leaf.text.length) splitLeaf(draft, pt.path, pt.offset, root);
  return index + 1;
};

export const insertInlineAtPoint = (
  draft: TxDraft,
  pt: Point,
  nodes: readonly Descendant[],
  root?: string,
  options?: { readonly select?: boolean }
): void => {
  const parentPath = pt.path.slice(0, -1);
  const insertIdx = splitForInsertion(draft, pt, root);
  const parent = getNode(draft, parentPath, root);
  const siblings = isElementNode(parent) ? parent.children : [];
  const nextSib = siblings[insertIdx];
  const toInsert: Descendant[] = [];
  for (const item of options ? nodes : coalesceAdjacentLeaves(nodes)) {
    if (
      (!options || !toInsert.length) &&
      isInline(draft, item) &&
      !isTextNode(toInsert.at(-1) ?? siblings[insertIdx - 1])
    ) {
      toInsert.push({ text: '' });
    }
    toInsert.push(item);
  }
  const last = toInsert.at(-1);
  const lastIndex = insertIdx + toInsert.length - 1;
  const lastPath = [...parentPath, lastIndex];
  const endsInline = isInline(draft, last);
  if (endsInline && !isTextNode(nextSib)) toInsert.push({ text: '' });
  draft.txHandle.insertNodes(parentPath, insertIdx, toInsert, root);
  if (options) {
    const endPt =
      isElementNode(last) && draft.activeSchema.isVoid(last) && !options.select
        ? pointsAfter(draft.txHandle, lastPath, root)
        : findEdgeTextPoint(draft, lastPath, true, root);
    if (
      isTextNode(last) &&
      isTextNode(nextSib) &&
      sameValue(
        copyOwnSafeProps(last, 'text'),
        copyOwnSafeProps(nextSib, 'text')
      )
    ) {
      draft.txHandle.joinNodes([...parentPath, lastIndex + 1], root);
    }
    if (endPt) setCollapsedSelection(draft, endPt, root);
    return;
  }
  const trailingPath = [...parentPath, lastIndex + 1];
  if (
    endsInline &&
    draft.activeSchema.isVoid(last.type) &&
    isTextNode(getNode(draft, trailingPath, root))
  ) {
    setCollapsedSelection(draft, { offset: 0, path: trailingPath }, root);
  } else {
    selectEdge(draft, lastPath, root);
  }
  mergeAdjacentEqualMarkLeaves(
    draft,
    parentPath,
    root,
    Math.max(1, insertIdx),
    insertIdx + toInsert.length
  );
};

export const insertInlineSliceAtPoint = (
  draft: TxDraft,
  pt: Point,
  nodes: readonly Descendant[],
  root?: string
) => insertInlineAtPoint(draft, pt, nodes, normalizeRoot(root));

export const adjacentVoidBlock = (
  draft: TxDraft,
  pt: Point,
  root?: string,
  backward = true
) => {
  if (pt.path.length < 2) return null;
  const block = nodesBlock(draft.txHandle, { at: pt, root });
  if (!block) return null;
  const [parent, index] = parentAndIndex(block[1]);
  const edge = findEdgeTextPoint(draft, block[1], !backward, root);
  if (!edge || isRangeExpanded(pt, edge) || (backward && !index)) {
    return null;
  }
  const adjacent = [...parent, index + (backward ? -1 : 1)];
  const node = getNode(draft, adjacent, root);
  if (
    !node ||
    !isElementNode(node) ||
    !draft.activeSchema.isVoid(node.type) ||
    !draft.activeSchema.getElementBehavior(node.type).selectable
  ) {
    return null;
  }
  return findEdgeTextPoint(draft, adjacent, backward, root);
};

export const deleteAndCollapse = (
  draft: TxDraft,
  { anchor, focus }: { anchor: Point; focus: Point },
  root?: string,
  unhang = true
) => {
  const next = deletion(draft).deleteExpandedTextRange(
    anchor,
    focus,
    root,
    unhang
  );
  if (next) {
    setCollapsedSelection(
      draft,
      moveExpandedInlineEdgeDeleteOutside(draft, anchor, focus, next, root),
      root
    );
  }
};

export const deleteInDirection = (
  draft: TxDraft,
  isBackward: boolean,
  opts?: {
    readonly distance?: number;
    readonly root?: string;
    readonly unit?: 'character' | 'line' | 'word';
  }
): void => {
  if (!draft.curSel || draft.curSel.kind !== 'text') return;
  const sel = draft.curSel;
  const selRoot = normalizeRoot(sel.root);
  if (opts?.root !== undefined && normalizeRoot(opts.root) !== selRoot) {
    return;
  }
  if (isRangeExpanded(sel.anchor, sel.focus)) {
    deleteAndCollapse(draft, sel, selRoot, false);
    return;
  }
  const unit = opts?.unit ?? 'character';
  const distance = Math.max(1, opts?.distance ?? 1);
  if (unit === 'character' && distance === 1) {
    const block = nodesBlock(draft.txHandle, { at: sel.anchor, root: selRoot });
    if (block && draft.activeSchema.isVoid(block[0].type)) {
      const [parent, index] = parentAndIndex(block[1]);
      nodesRemove(draft.txHandle, { at: block[1], root: selRoot });
      const point =
        findEdgeTextPoint(draft, block[1], false, selRoot) ??
        (index > 0
          ? findEdgeTextPoint(draft, [...parent, index - 1], true, selRoot)
          : null);
      if (point) setCollapsedSelection(draft, point, selRoot);
      return;
    }
    const adjacent = adjacentVoidBlock(draft, sel.anchor, selRoot, isBackward);
    if (adjacent) {
      setCollapsedSelection(draft, adjacent, selRoot);
      return;
    }
    if (deleteEmptyInline(draft, sel.anchor, selRoot)) return;
  }
  deletion(draft).deleteAtPoint(sel.anchor, selRoot, true, {
    distance,
    reverse: isBackward,
    unit,
  });
};

const cache = new WeakMap<TxDraft, ReturnType<typeof createTxDeleteHelpers>>();
export function deletion(draft: TxDraft) {
  let helpers = cache.get(draft);
  if (!helpers) {
    helpers = createTxDeleteHelpers(
      draft.operations,
      setCollapsedSelection.bind(null, draft),
      getNode.bind(null, draft),
      childrenAt.bind(null, draft),
      findEdgeTextPoint.bind(null, draft),
      () => Boolean(draft.txHandle.tags.has?.('defer-composition-merge'))
    );
    cache.set(draft, helpers);
  }
  return helpers;
}
