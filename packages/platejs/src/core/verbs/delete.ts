import { hasSameLeafMarks, pathCompare } from '../clone';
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
  childrenAt,
  findEdgeTextPoint,
  getDefaultBlockType,
  getNode,
  getRootChildren,
  insertNodes,
  isSetContentRoot,
  removeNodes,
  setNodeProps,
} from '../tx-operations';
import type { TxDraft } from '../tx-types';
import { parentAndIndex } from '../tx-utils';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Point,
} from '../types';
import { coalesceAdjacentLeaves, mergeAdjacentEqualMarkLeaves } from './marks';
import { nodesBlock, nodesRemove, nodesUnwrap } from './nodes';
import { pointsAfter } from './points';
import {
  isNonEditableElement,
  selectEdge,
  setCollapsedSelection,
} from './selection';

const isTableType = (type: string): boolean =>
  type === 'table_grid' || TABLE_BOUNDARY_TYPES.has(type);

export const coversWholeRoot = (
  draft: TxDraft,
  anchor: Point,
  focus: Point,
  root?: string
): boolean => {
  const normRoot = normalizeRoot(root);
  if (isSetContentRoot(draft, normRoot)) return false;
  const kids = getRootChildren(draft, normRoot);
  if (
    !kids.length ||
    (isElementNode(kids[0]) && draft.activeSchema.isVoid(kids[0].type))
  ) {
    return false;
  }
  const [start, end] = orderRangePoints(anchor, focus);
  const firstPt = findEdgeTextPoint(draft, [], false, normRoot);
  const lastPt = findEdgeTextPoint(draft, [], true, normRoot);
  return Boolean(
    firstPt &&
    lastPt &&
    pathCompare(start.path, firstPt.path) === 0 &&
    start.offset === 0 &&
    pathCompare(end.path, lastPt.path) === 0 &&
    end.offset >= lastPt.offset
  );
};

export const resetWholeRootBlock = (draft: TxDraft, root?: string): void => {
  const normRoot = normalizeRoot(root);
  const defaultType = getDefaultBlockType(draft);
  const kids = getRootChildren(draft, normRoot);
  if (
    kids.some((c) => isElementNode(c) && isTableType(c.type)) &&
    kids.every((c) => !collectNodeText(c).length)
  ) {
    removeNodes(draft, [], 0, kids.length, normRoot);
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
  if (kids.length !== 1) return;
  for (;;) {
    const top = getNode(draft, [0], normRoot);
    if (
      !isElementNode(top) ||
      draft.activeSchema.isVoid(top.type) ||
      isTableType(top.type) ||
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
    isElementNode(kept) &&
    !draft.activeSchema.isVoid(kept.type) &&
    !isTableType(kept.type) &&
    kept.children.every((c) => isTextNode(c) && !c.text.length)
  ) {
    const patch: Record<string, unknown> = {};
    if (kept.type !== defaultType) patch.type = defaultType;
    for (const k of Object.keys(kept)) {
      if (k !== 'children' && k !== 'id' && k !== 'type') patch[k] = undefined;
    }
    if (Object.keys(patch).length) setNodeProps(draft, [0], patch, normRoot);
  }
  if (draft.curSel === null) selectEdge(draft, [0], normRoot, false);
};

export const deleteEmptyInline = (
  draft: TxDraft,
  pt: Point,
  root?: string
): boolean => {
  if (pt.offset !== 0 || pt.path.length < 2) return false;
  const normRoot = normalizeRoot(root);
  const leaf = getNode(draft, pt.path, normRoot);
  if (!isTextNode(leaf) || leaf.text.length) return false;
  const parentPath = pt.path.slice(0, -1);
  const parent = getNode(draft, parentPath, normRoot);
  if (
    !isElementNode(parent) ||
    !draft.activeSchema.isInline(parent.type) ||
    draft.activeSchema.isVoid(parent.type) ||
    isNonEditableElement(draft, parent.type) ||
    collectNodeText(parent).length
  ) {
    return false;
  }
  const next = deletion(draft).removeAndSettleInline(
    parentPath,
    undefined,
    root,
    true
  );
  if (next) setCollapsedSelection(draft, next, root);
  return true;
};

const moveExpandedInlineEdgeDeleteOutside = (
  draft: TxDraft,
  anchor: Point,
  focus: Point,
  landed: Point,
  root?: string
): Point => {
  if (!isRangeExpanded(anchor, focus) || landed.path.length < 2) return landed;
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
  const remaining = collectNodeText(parent);
  if (!remaining.length) return landed;
  const [grandParentPath, inlineIdx] = parentAndIndex(parentPath);
  const before = start.offset === 0 && inlineIdx > 0;
  const after = end.offset > start.offset && start.offset >= remaining.length;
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
  if (pt.offset < leaf.text.length) {
    draft.txHandle.splitLeaf(pt.path, pt.offset, root);
  }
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
      hasSameLeafMarks(last, nextSib)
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
  } else selectEdge(draft, lastPath, root);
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
  if (!edge || isRangeExpanded(pt, edge) || (backward && !index)) return null;
  const adjacent = [...parent, index + (backward ? -1 : 1)];
  const node = getNode(draft, adjacent, root);
  return isElementNode(node) &&
    draft.activeSchema.isVoid(node.type) &&
    draft.activeSchema.getElementBehavior(node.type).selectable
    ? findEdgeTextPoint(draft, adjacent, backward, root)
    : null;
};

export const deleteAndCollapse = (
  draft: TxDraft,
  { anchor, focus }: { anchor: Point; focus: Point },
  root?: string,
  unhang = true,
  adjustEdge = true,
  alwaysSelect = true
) => {
  const before = draft.recordedSteps.length;
  const hadSelection = draft.curSel !== null;
  const next = deletion(draft).deleteExpandedTextRange(
    anchor,
    focus,
    root,
    unhang
  );
  if (next && (alwaysSelect || (hadSelection && draft.curSel === null))) {
    const landed =
      adjustEdge && draft.recordedSteps.length !== before
        ? moveExpandedInlineEdgeDeleteOutside(draft, anchor, focus, next, root)
        : next;
    setCollapsedSelection(draft, landed, root);
  }
  return draft.recordedSteps.length !== before;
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
  const sel = draft.curSel;
  if (sel?.kind !== 'text') return;
  const selRoot = normalizeRoot(sel.root);
  if (opts?.root !== undefined && normalizeRoot(opts.root) !== selRoot) return;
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

const cache =
  /*#__PURE__*/
  new WeakMap<TxDraft, ReturnType<typeof createTxDeleteHelpers>>();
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
