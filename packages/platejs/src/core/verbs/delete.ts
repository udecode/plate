import { pathCompare } from '../clone';
import { collectNodeText } from '../node-query';
import { asObject, isNumber, isObj, isString } from '../plugin-utils';
import { nodesBlock } from '../queries/nodes';
import { isInline } from '../repair';
import {
  getTxScope,
  mintRawPath,
  RAW_ROOT_PATH,
  rawChild,
  rawParent,
  rawParentAndIndex,
  resolveScopeOpts,
  resolveScopeRoot,
  resolveScopeTextPoint,
} from '../scope-coords';
import { TABLE_BOUNDARY_TYPES } from '../selected-cells';
import { explicitRootOf } from '../selection-root';
import { normalizeRoot } from '../step-validate';
import {
  deleteAtPoint,
  deleteExpandedTextRange,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
  removeAndSettleInline,
} from '../tx-delete';
import {
  deleteRawText,
  getTxDraft,
  NOT_INTERCEPTED,
  runVerbInterceptor,
} from '../tx-internal';
import {
  findEdgeTextPoint,
  getDefaultBlockType,
  getNode,
  getRootChildren,
  insertNodes,
  isSetContentRoot,
  removeNodes,
  resolveTxTarget,
  setNodeProps,
} from '../tx-operations';
import {
  isNonEditableElement,
  selectEdge,
  setCollapsedSelection,
} from '../tx-selection';
import type { Transaction, TxDraft } from '../tx-types';
import { isElementNode, isTextNode, type Path, type Point } from '../types';
import { nodesRemove } from './remove';
import { nodesUnwrap } from './wrap';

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
  const firstPt = findEdgeTextPoint(draft, RAW_ROOT_PATH, false, normRoot);
  const lastPt = findEdgeTextPoint(draft, RAW_ROOT_PATH, true, normRoot);
  return Boolean(
    firstPt &&
    lastPt &&
    pathCompare(start.path, firstPt.path) === 0 &&
    start.offset === 0 &&
    pathCompare(end.path, lastPt.path) === 0 &&
    end.offset >= lastPt.offset
  );
};

const resetRootToDefaultBlock = (
  draft: TxDraft,
  count: number,
  defaultType: string,
  normRoot?: string
): void => {
  removeNodes(draft, RAW_ROOT_PATH, 0, count, normRoot);
  insertNodes(
    draft,
    RAW_ROOT_PATH,
    0,
    [{ children: [{ text: '' }], type: defaultType }],
    normRoot
  );
  setCollapsedSelection(draft, { offset: 0, path: [0, 0] }, normRoot);
};

export const resetWholeRootBlock = (draft: TxDraft, root?: string): void => {
  const normRoot = normalizeRoot(root);
  const defaultType = getDefaultBlockType(draft);
  const kids = getRootChildren(draft, normRoot);
  if (
    kids.some((c) => isElementNode(c) && isTableType(c.type)) &&
    kids.every((c) => !collectNodeText(c).length)
  ) {
    resetRootToDefaultBlock(draft, kids.length, defaultType, normRoot);
    return;
  }
  if (kids.length !== 1) return;
  const firstBlockPath = rawChild(RAW_ROOT_PATH, 0);
  for (;;) {
    const top = getNode(draft, firstBlockPath, normRoot);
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
    if (getNode(draft, firstBlockPath, normRoot) === top) break;
  }
  const kept = getNode(draft, firstBlockPath, normRoot);
  if (
    isElementNode(kept) &&
    !draft.activeSchema.isVoid(kept.type) &&
    !isTableType(kept.type) &&
    !collectNodeText(kept).length &&
    kept.children.some(isElementNode)
  ) {
    resetRootToDefaultBlock(draft, 1, defaultType, normRoot);
    return;
  }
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
    if (Object.keys(patch).length) {
      setNodeProps(draft, firstBlockPath, patch, normRoot);
    }
  }
  if (draft.curSel === null) selectEdge(draft, firstBlockPath, normRoot, false);
};

const deleteEmptyInline = (
  draft: TxDraft,
  pt: Point,
  root?: string
): boolean => {
  if (pt.offset !== 0 || pt.path.length < 2) return false;
  const normRoot = normalizeRoot(root);
  const leafPath = mintRawPath(pt.path);
  const leaf = getNode(draft, leafPath, normRoot);
  if (!isTextNode(leaf) || leaf.text.length) return false;
  const parentPath = rawParent(leafPath);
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
  const next = removeAndSettleInline(draft, parentPath, undefined, root, true);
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
  const landedPath = mintRawPath(landed.path);
  const parentPath = rawParent(landedPath);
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
  const [grandParentPath, inlineIdx] = rawParentAndIndex(parentPath);
  const before = start.offset === 0 && inlineIdx > 0;
  const after = end.offset > start.offset && start.offset >= remaining.length;
  if (before || after) {
    const edge = findEdgeTextPoint(draft, parentPath, after, normRoot);
    if (edge && !isRangeExpanded(landed, edge)) {
      const path = rawChild(grandParentPath, inlineIdx + (after ? 1 : -1));
      const sibling = getNode(draft, path, normRoot);
      if (isTextNode(sibling)) {
        return { offset: after ? 0 : sibling.text.length, path };
      }
    }
  }
  return landed;
};

export const adjacentVoidBlock = (
  draft: TxDraft,
  pt: Point,
  root?: string,
  backward = true
) => {
  if (pt.path.length < 2) return null;
  const block = nodesBlock(draft.txHandle, { at: pt, root });
  if (!block) return null;
  const blockPath = mintRawPath(block[1]);
  const [parent, index] = rawParentAndIndex(blockPath);
  const edge = findEdgeTextPoint(draft, blockPath, !backward, root);
  if (!edge || isRangeExpanded(pt, edge) || (backward && !index)) return null;
  const adjacent = rawChild(parent, index + (backward ? -1 : 1));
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
  alwaysSelect = true,
  resetWhole?: boolean | 'ifChanged'
) => {
  const whole = Boolean(
    resetWhole && coversWholeRoot(draft, anchor, focus, root)
  );
  const before = draft.recordedSteps.length;
  const hadSelection = draft.curSel !== null;
  const next = deleteExpandedTextRange(draft, anchor, focus, root, unhang);
  const changed = draft.recordedSteps.length !== before;
  if (next && (alwaysSelect || (hadSelection && draft.curSel === null))) {
    const landed =
      adjustEdge && changed
        ? moveExpandedInlineEdgeDeleteOutside(draft, anchor, focus, next, root)
        : next;
    setCollapsedSelection(draft, landed, root);
  }
  if (whole && (resetWhole === true || changed)) {
    resetWholeRootBlock(draft, root);
  }
  return changed;
};

const deleteTextCommand = (
  draft: TxDraft,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string,
  directional?: boolean
): void => {
  if (Array.isArray(pathOrOpts)) {
    draft.txHandle.deleteText(pathOrOpts, offset ?? 0, length ?? 0, root);
    return;
  }
  const opts = asObject(pathOrOpts);
  const at = opts?.at;
  const implicit = at === undefined;
  const resolved =
    directional && implicit
      ? normalizeRoot(
          draft.curSel?.kind === 'text' ? draft.curSel.root : undefined
        )
      : resolveTxTarget(draft, explicitRootOf(opts), at);
  if (resolved === INVALID_ROOT) return;
  if (
    directional &&
    opts?.root !== undefined &&
    normalizeRoot(opts.root as string) !== resolved
  ) {
    return;
  }
  const range = implicit
    ? draft.curSel?.kind === 'text'
      ? draft.curSel
      : null
    : isRangeLike(at)
      ? at
      : null;
  if (range) {
    if (implicit && normalizeRoot(range.root) !== resolved) return;
    if (isRangeExpanded(range.anchor, range.focus)) {
      deleteAndCollapse(
        draft,
        range,
        resolved,
        directional ? false : opts?.hanging !== true,
        directional ? true : implicit,
        directional ? true : implicit,
        directional ? false : 'ifChanged'
      );
      return;
    }
    const unit = isString(opts?.unit) ? opts.unit : 'character';
    const rawDist = opts?.distance;
    const singleChar =
      unit === 'character' &&
      (!isNumber(rawDist) || !Number.isFinite(rawDist) || rawDist < 2);
    if (implicit && singleChar) {
      if (directional) {
        const block = nodesBlock(draft.txHandle, {
          at: range.anchor,
          root: resolved,
        });
        if (block && draft.activeSchema.isVoid(block[0].type)) {
          const blockPath = mintRawPath(block[1]);
          const [parent, index] = rawParentAndIndex(blockPath);
          nodesRemove(draft.txHandle, { at: blockPath, root: resolved });
          const point =
            findEdgeTextPoint(draft, blockPath, false, resolved) ??
            (index > 0
              ? findEdgeTextPoint(
                  draft,
                  rawChild(parent, index - 1),
                  true,
                  resolved
                )
              : null);
          if (point) setCollapsedSelection(draft, point, resolved);
          return;
        }
        const adjacent = adjacentVoidBlock(
          draft,
          range.anchor,
          resolved,
          opts?.reverse !== false
        );
        if (adjacent) {
          setCollapsedSelection(draft, adjacent, resolved);
          return;
        }
      }
      if (deleteEmptyInline(draft, range.anchor, resolved)) return;
    }
    deleteAtPoint(draft, range.anchor, resolved, implicit, opts);
  } else if (isPointLike(at)) {
    deleteAtPoint(draft, at, resolved, false, opts);
  } else if (Array.isArray(at)) {
    const point = findEdgeTextPoint(
      draft,
      mintRawPath(at),
      opts?.reverse !== false,
      resolved
    );
    if (point) deleteAtPoint(draft, point, resolved, false, opts);
  }
};

export const deletion = (draft: TxDraft) => ({
  deleteExpandedTextRange: (a: Point, f: Point, r?: string, u?: boolean) =>
    deleteExpandedTextRange(draft, a, f, r, u),
});

/** Scope-aware free verb for text deletion (positional or options form). */
export const textDelete = (
  tx: Transaction,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
): void => {
  const draft = getTxDraft(tx);
  if (Array.isArray(pathOrOpts)) {
    const delLen = length ?? 0;
    if (delLen <= 0) return;
    const normRoot = resolveScopeRoot(tx, root);
    const rawPt = resolveScopeTextPoint(
      tx,
      pathOrOpts,
      offset ?? 0,
      root,
      delLen
    );
    deleteRawText(draft, rawPt, delLen, normRoot);
    return;
  }
  const scope = getTxScope(tx);
  const rawOpts = isObj(pathOrOpts)
    ? resolveScopeOpts(tx, pathOrOpts)
    : scope?.defaultRoot
      ? ({ root: scope.defaultRoot } as Record<string, unknown>)
      : undefined;
  if (
    scope?.isProjected &&
    !(isObj(pathOrOpts) && pathOrOpts.at !== undefined) &&
    !scope.getViewSelection()
  ) {
    return;
  }
  const intercepted = runVerbInterceptor(draft, textDelete, [
    draft.txHandle,
    rawOpts,
    offset,
    length,
    resolveScopeRoot(tx, root),
  ]);
  if (intercepted !== NOT_INTERCEPTED) return;
  deleteTextCommand(draft, rawOpts, offset, length, resolveScopeRoot(tx, root));
};

type DirDeleteOpts = {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'character' | 'line' | 'word';
};

const dirDelete = (reverse: boolean) => {
  const fn = (tx: Transaction, opts?: DirDeleteOpts) => {
    const draft = getTxDraft(tx);
    const scope = getTxScope(tx);
    if (scope?.isProjected) {
      const viewSel = scope.getViewSelection();
      if (!viewSel) return;
      if (viewSel.kind === 'text') {
        const selRoot = opts?.root ?? viewSel.root;
        scope.toRawTextPoint(
          viewSel.anchor.path,
          viewSel.anchor.offset,
          selRoot,
          0
        );
        if (
          viewSel.focus.offset !== viewSel.anchor.offset ||
          pathCompare(viewSel.focus.path, viewSel.anchor.path) !== 0
        ) {
          scope.toRawTextPoint(
            viewSel.focus.path,
            viewSel.focus.offset,
            selRoot,
            0
          );
        }
      }
    }
    const rawOpts = scope
      ? resolveScopeOpts(tx, opts as Record<string, unknown> | undefined)
      : opts;
    const intercepted = runVerbInterceptor(draft, fn, [
      draft.txHandle,
      rawOpts,
    ]);
    if (intercepted !== NOT_INTERCEPTED) return;
    deleteTextCommand(
      draft,
      { ...rawOpts, reverse },
      undefined,
      undefined,
      undefined,
      true
    );
  };
  return fn;
};

/** Deletes backward from the current selection or target in a transaction. */
export const textDeleteBackward =
  /*#__PURE__*/
  dirDelete(true);

/** Deletes forward from the current selection or target in a transaction. */
export const textDeleteForward =
  /*#__PURE__*/
  dirDelete(false);
