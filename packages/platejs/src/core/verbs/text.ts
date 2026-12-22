import { chunkedGet, getDocMainChunks } from '../chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  hasSameLeafMarks,
  isSafeObjectKey,
  pathCompare,
  sameValue,
} from '../clone';
import type { Editor } from '../editor-types';
import { collectNodeText, readTextString } from '../node-query';
import {
  assertEnvelopeSchema,
  validateSharedStateRecords,
} from '../persistence';
import {
  asObject,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from '../plugin-utils';
import { isInline } from '../repair';
import { selectedCells, TABLE_BOUNDARY_TYPES } from '../selected-cells';
import { explicitRootOf, trySelectionRoot } from '../selection-root';
import { getRichRuntimeHelpers } from '../service-registry';
import { allocateElementId } from '../session';
import { normalizeRoot } from '../step-validate';
import { getTxDraft } from '../tx';
import {
  clampLeafOffset,
  deleteAtPoint,
  deleteExpandedTextRange,
  hasVoidAncestor,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
  removeAndSettleInline,
} from '../tx-delete';
import {
  assertOpen,
  canInsertNodesAt,
  createRoot,
  deleteRecord,
  deleteRoot,
  findEdgeTextPoint,
  getDefaultBlockType,
  getNode,
  getRootChildren,
  getValue,
  insertNodes,
  isSetContentRoot,
  isSharedChildRootSlot,
  matchingTextSelection,
  mergeTextAt,
  removeNodes,
  resolveTxTarget,
  setLeafMarks,
  setMeta,
  setNodeProps,
  setRecord,
  spliceText,
  splitLeaf,
} from '../tx-operations';
import type { Transaction, TxDraft } from '../tx-types';
import {
  dedupeNodeSelectionPaths,
  diffRecordMaps,
  EMPTY_META,
  extractLeafMarks,
  optRoot,
  parentAndIndex,
  readRootSafe,
  reserveRootKey,
  visitAllRootRefs,
} from '../tx-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Selection,
  type TextNode,
} from '../types';
import {
  collapseExpandedRange,
  nodesBlock,
  nodesEntries,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  nodesSet,
  nodesUnwrap,
  pointsAfter,
  pointsEnd,
  pointsStart,
  removeSelectedPaths,
  resolveActiveTextPoint,
} from './nodes';
import { applyCopyPropertyPolicies, rootsCreate } from './roots';
import {
  isNonEditableElement,
  selectEdge,
  setCollapsedSelection,
} from './selection';

const rootTextLength = (draft: TxDraft, root?: string) =>
  getRootChildren(draft, root).reduce(
    (sum, node) => sum + collectNodeText(node).length,
    0
  );

const isTableType = (type: string): boolean =>
  type === 'table_grid' || TABLE_BOUNDARY_TYPES.has(type);

const coversWholeRoot = (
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

const resetWholeRootBlock = (draft: TxDraft, root?: string): void => {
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

const deleteEmptyInline = (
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

const splitForInsertion = (
  draft: TxDraft,
  pt: Point,
  root?: string
): number => {
  const index = pt.path.at(-1) ?? 0;
  const leaf = getNode(draft, pt.path, root);
  if (!isTextNode(leaf) || !leaf.text.length || !(pt.offset > 0)) return index;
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

const insertInlineSliceAtPoint = (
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

const deleteAndCollapse = (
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
  const at = directional ? undefined : opts?.at;
  const implicit = at === undefined;
  const resolved = directional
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
          const [parent, index] = parentAndIndex(block[1]);
          nodesRemove(draft.txHandle, { at: block[1], root: resolved });
          const point =
            findEdgeTextPoint(draft, block[1], false, resolved) ??
            (index > 0
              ? findEdgeTextPoint(draft, [...parent, index - 1], true, resolved)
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
      at,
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

const insertTextAtSelection = (
  draft: TxDraft,
  input: string,
  opts?: {
    readonly at?: Path | Point | Selection | null;
    readonly root?: string;
  }
): void => {
  let text = input;
  if (text.length === 0) return;
  const activeStoredMarks = draft.curStoredMarks;
  const rawOptRoot = opts?.root;
  const hasOptRoot = rawOptRoot !== undefined;
  const targetRoot = resolveTxTarget(draft, rawOptRoot, opts?.at);
  if (targetRoot === INVALID_ROOT) return;
  const sel = matchingTextSelection(draft, rawOptRoot, targetRoot);

  let collapsedAfterDelete: Point | null = null;
  const rangeToDelete = isRangeLike(opts?.at)
    ? opts.at
    : !opts?.at && sel
      ? sel
      : null;
  if (
    rangeToDelete &&
    isRangeExpanded(rangeToDelete.anchor, rangeToDelete.focus)
  ) {
    if (
      hasVoidAncestor(draft, rangeToDelete.anchor.path, targetRoot) ||
      hasVoidAncestor(draft, rangeToDelete.focus.path, targetRoot)
    ) {
      return;
    }
    collapsedAfterDelete = deleteExpandedTextRange(
      draft,
      rangeToDelete.anchor,
      rangeToDelete.focus,
      targetRoot
    );
    if (!collapsedAfterDelete) return;
  }

  if (
    Array.isArray(opts?.at) &&
    opts.at.length > 0 &&
    hasVoidAncestor(draft, opts.at, targetRoot)
  ) {
    return;
  }

  if (draft.params.maxLength !== undefined) {
    const used = rootTextLength(draft, targetRoot);
    text = text.slice(0, Math.max(0, draft.params.maxLength - used));
    if (!text) return;
  }
  if (
    opts?.at === undefined &&
    draft.curSel?.kind === 'node' &&
    normalizeRoot(draft.curSel.root ?? undefined) === targetRoot
  ) {
    if (
      draft.curSel.paths.some((path) => {
        const node = getNode(draft, path, targetRoot);
        return (
          isElementNode(node) &&
          node.childRoots &&
          draft.activeSchema.isVoid(node.type)
        );
      })
    ) {
      return;
    }
    const type = getDefaultBlockType(draft);
    sliceReplace(draft.txHandle, {
      content: [{ type, children: [{ text, ...activeStoredMarks }] }],
    });
    return;
  }
  const pt = collapsedAfterDelete
    ? {
        offset: collapsedAfterDelete.offset,
        path: collapsedAfterDelete.path,
        root: targetRoot,
      }
    : resolveActiveTextPoint(
        draft,
        opts?.at,
        targetRoot,
        hasOptRoot || opts?.at !== undefined
      );
  if (pt) {
    if (hasVoidAncestor(draft, pt.path, pt.root)) return;
    const leaf = getNode(draft, pt.path, pt.root);
    if (!isTextNode(leaf)) return;
    const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
    const isNonInclusiveMark = (key: string): boolean => {
      const prop = draft.activeSchema.property?.({ key, placement: 'text' }) as
        | { readonly lifecycle?: { readonly inclusive?: boolean } }
        | undefined;
      return prop?.lifecycle?.inclusive === false;
    };
    const finishInsertion = (path: Path, offset: number) => {
      if (activeStoredMarks !== null) draft.curStoredMarks = null;
      if (!opts?.at && sel) {
        setCollapsedSelection(
          draft,
          { offset: offset + text.length, path },
          pt.root
        );
      }
    };
    const spliceAndFinish = (
      offset: number,
      keepMarks?: Readonly<Record<string, unknown>> | null
    ) => {
      const keep = Boolean(
        keepMarks &&
        safeOffset === leaf.text.length &&
        Object.keys(keepMarks).some(isNonInclusiveMark)
      );
      spliceText(draft, pt.path, offset, text, pt.root);
      finishInsertion(pt.path, offset);
      if (keep && keepMarks) draft.curStoredMarks = { ...keepMarks };
    };
    if (activeStoredMarks !== null) {
      const nextMarks = extractLeafMarks(activeStoredMarks);
      const leafMarks = extractLeafMarks(leaf);
      if (leaf.text.length === 0) {
        const markPatch: Record<string, unknown> = {};
        diffRecordMaps(
          leafMarks,
          nextMarks,
          (k) => {
            markPatch[k] = undefined;
          },
          (k, v) => {
            markPatch[k] = v;
          }
        );
        if (Object.keys(markPatch).length > 0) {
          setLeafMarks(draft, pt.path, markPatch, pt.root);
        }
      }
      if (!leaf.text.length || sameValue(leafMarks, nextMarks)) {
        spliceAndFinish(
          leaf.text.length ? safeOffset : 0,
          leaf.text.length ? nextMarks : null
        );
        return;
      }
      const [parentPath, leafIdx] = parentAndIndex(pt.path);
      if (safeOffset > 0 && safeOffset < leaf.text.length) {
        splitLeaf(draft, pt.path, safeOffset, pt.root);
      }
      const insertIdx = safeOffset > 0 ? leafIdx + 1 : leafIdx;
      insertNodes(
        draft,
        parentPath,
        insertIdx,
        [{ ...nextMarks, text }],
        pt.root
      );
      finishInsertion([...parentPath, insertIdx], 0);
      return;
    }
    if (
      !collapsedAfterDelete &&
      leaf.text.length > 0 &&
      safeOffset === leaf.text.length
    ) {
      const leafMarks = extractLeafMarks(leaf);
      const markKeys = Object.keys(leafMarks);
      const [parentPath, leafIdx] = parentAndIndex(pt.path);
      const nextSibPath: Path = [...parentPath, leafIdx + 1];
      const nextSib = getNode(draft, nextSibPath, pt.root);
      const nextMarks =
        nextSib && isTextNode(nextSib) ? extractLeafMarks(nextSib) : null;
      const shouldDrop = (k: string) =>
        isNonInclusiveMark(k) &&
        !(nextMarks && sameValue(nextMarks[k], leafMarks[k]));
      if (markKeys.some(shouldDrop)) {
        const keptMarks: Record<string, unknown> = {};
        for (const k of markKeys) {
          if (!shouldDrop(k)) keptMarks[k] = leafMarks[k];
        }
        const targetLeaf: TextNode = { ...keptMarks, text };
        if (
          nextSib &&
          isTextNode(nextSib) &&
          hasSameLeafMarks(targetLeaf, nextSib)
        ) {
          spliceText(draft, nextSibPath, 0, text, pt.root);
        } else {
          insertNodes(draft, parentPath, leafIdx + 1, [targetLeaf], pt.root);
        }
        finishInsertion(nextSibPath, 0);
        return;
      }
    }
    spliceAndFinish(
      safeOffset,
      collapsedAfterDelete ? extractLeafMarks(leaf) : null
    );
  } else if (
    opts?.at === undefined ||
    (Array.isArray(opts.at) && opts.at.length === 0)
  ) {
    const nextLeaf = {
      text,
      ...(activeStoredMarks && extractLeafMarks(activeStoredMarks)),
    };
    if (activeStoredMarks) draft.curStoredMarks = null;
    insertNodes(
      draft,
      [],
      0,
      [{ children: [nextLeaf], type: 'paragraph' }],
      targetRoot
    );
  }
};

export const insertText = (
  draft: TxDraft,
  path: Path | string,
  offset?:
    | number
    | {
        readonly at?: Path | Point | Selection | null;
        readonly root?: string;
      },
  text?: string,
  root?: string
) => {
  if (isString(path)) {
    insertTextAtSelection(draft, path, isObj(offset) ? offset : undefined);
    return;
  }
  if (!isString(text) || text.length === 0) return;
  spliceText(
    draft,
    path,
    isNumber(offset) ? offset : 0,
    text,
    normalizeRoot(root)
  );
};

type DirDeleteOpts = {
  readonly distance?: number;
  readonly root?: string;
  readonly unit?: 'character' | 'line' | 'word';
};
const dirDelete =
  (reverse: boolean) => (tx: Transaction, opts?: DirDeleteOpts) =>
    deleteTextCommand(
      getTxDraft(tx),
      { ...opts, reverse },
      undefined,
      undefined,
      undefined,
      true
    );

export const textDelete = (
  tx: Transaction,
  pathOrOpts?: Path | Record<string, unknown>,
  offset?: number,
  length?: number,
  root?: string
) => deleteTextCommand(getTxDraft(tx), pathOrOpts, offset, length, root);

export const textDeleteBackward =
  /*#__PURE__*/
  dirDelete(true);

export const textDeleteForward =
  /*#__PURE__*/
  dirDelete(false);

export const textInsert = (
  tx: Transaction,
  textOrPath: string | Path,
  offsetOrOpts?: number | { readonly at?: any; readonly root?: string },
  text?: string,
  root?: string
) => insertText(getTxDraft(tx), textOrPath, offsetOrOpts, text, root);

export const textString = (
  tx: Transaction,
  at?:
    | Path
    | Selection
    | { readonly anchor: Point; readonly focus: Point; readonly root?: string },
  root?: string
): string => {
  const draft = getTxDraft(tx);
  return readTextString(
    (p, r) => getNode(draft, p, normalizeRoot(r)),
    (r) => getRootChildren(draft, normalizeRoot(r)),
    tx.nodes.entries,
    at,
    normalizeRoot(root)
  );
};

export function findFirstRangeLeaf(
  entries: Iterable<readonly [Descendant, Path]>,
  start: Point,
  end: Point,
  accept?: (node: TextNode, path: Path) => boolean
): TextNode | null {
  for (const [node, path] of entries) {
    if (!isTextNode(node)) continue;
    const cmpS = pathCompare(path, start.path);
    const cmpE = pathCompare(path, end.path);
    if (
      cmpS < 0 ||
      cmpE > 0 ||
      (cmpS === 0 && node.text.length && start.offset >= node.text.length) ||
      (cmpE === 0 && !end.offset) ||
      (accept && !accept(node, path))
    ) {
      continue;
    }
    return node;
  }
  return null;
}

export const mergeAdjacentEqualMarkLeaves = (
  draft: TxDraft,
  parentPath: Path,
  root?: string,
  from = 1,
  to = Infinity
): void => {
  if (!parentPath.length) return;
  const normRoot = normalizeRoot(root);
  const parent = getNode(draft, parentPath, normRoot);
  if (!isElementNode(parent) || parent.children.length <= 1) return;
  for (let i = Math.min(parent.children.length - 1, to); i >= from; i -= 1) {
    mergeTextAt(draft, parentPath, i, normRoot);
  }
};

const markLeafRange = (
  draft: TxDraft,
  path: Path,
  length: number,
  from: number,
  to: number,
  patch: Readonly<Record<string, unknown>>,
  root?: string
) => {
  let target = path;
  if (to < length) draft.txHandle.splitLeaf(path, to, root);
  if (from > 0) {
    draft.txHandle.splitLeaf(path, from, root);
    const [parent, index] = parentAndIndex(path);
    target = [...parent, index + 1];
  }
  draft.txHandle.setLeafMarks(target, patch, root);
  return target;
};

export const trackLeafParent = (
  _draft: TxDraft,
  parents: Map<string, Path>,
  path: Path
) => {
  if (path.length > 1) {
    const parent = path.slice(0, -1);
    parents.set(parent.join(','), parent);
  }
};

export const mergeTouchedLeafParents = (
  draft: TxDraft,
  parents: ReadonlyMap<string, Path>,
  root?: string
) => {
  for (const p of parents.values()) {
    mergeAdjacentEqualMarkLeaves(draft, p, root);
  }
};

export const coalesceAdjacentLeaves = (
  list: readonly Descendant[]
): Descendant[] => {
  const out: Descendant[] = [];
  for (const node of list) {
    if (isTextNode(node)) {
      const prev = out.at(-1);
      if (isTextNode(prev) && hasSameLeafMarks(prev, node)) {
        out[out.length - 1] = { ...prev, text: prev.text + node.text };
      } else out.push(node);
    } else {
      out.push({ ...node, children: coalesceAdjacentLeaves(node.children) });
    }
  }
  return out;
};

export const applyRangeMarkPatch = (
  tx: Transaction,
  draft: TxDraft,
  start: Point,
  end: Point,
  patch: Readonly<Record<string, unknown>>,
  root: string | undefined,
  opts?: {
    readonly backward?: boolean;
    readonly match?: (node: TextNode, path: Path) => boolean;
    readonly reselect?: boolean;
    readonly respectAcceptsMarks?: boolean;
  }
): void => {
  const selectRange = (first: Point, last: Point) => {
    if (opts?.reselect) {
      tx.setSelection({
        anchor: opts.backward ? last : first,
        focus: opts.backward ? first : last,
        kind: 'text',
        ...optRoot(root),
      });
    }
  };
  if (pathCompare(start.path, end.path) === 0) {
    const leaf = getNode(draft, start.path, root);
    if (!isTextNode(leaf) || (opts?.match && !opts.match(leaf, start.path))) {
      return;
    }
    const from = clampLeafOffset(start.offset, leaf);
    const to = Math.max(from, clampLeafOffset(end.offset, leaf));
    if (!opts?.reselect && to <= from) return;
    const target = markLeafRange(
      draft,
      start.path,
      leaf.text.length,
      from,
      to,
      patch,
      root
    );
    selectRange(
      { offset: 0, path: target },
      { offset: to - from, path: target }
    );
    mergeAdjacentEqualMarkLeaves(draft, target.slice(0, -1), root);
    return;
  }
  const leaves: Path[] = [];
  for (const [n, p] of nodesEntries(tx, { root })) {
    if (!isTextNode(n) || pathCompare(p, start.path) < 0) continue;
    if (pathCompare(p, end.path) > 0) break;
    if (opts?.match && !opts.match(n, p)) continue;
    if (
      opts?.respectAcceptsMarks &&
      !acceptsMarks(draft, p, root) &&
      !Object.hasOwn(patch, 'authored')
    ) {
      continue;
    }
    leaves.push(p);
  }
  let nextStartPt = start;
  let nextEndPt = end;
  let didSplit = false;
  const touched = new Map<string, Path>();
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const p = leaves[i];
    const leaf = getNode(draft, p, root);
    if (!isTextNode(leaf)) continue;
    const atStart = pathCompare(p, start.path) === 0;
    const atEnd = pathCompare(p, end.path) === 0;
    const from = atStart ? Math.max(0, start.offset) : 0;
    const to = atEnd
      ? Math.min(end.offset, leaf.text.length)
      : leaf.text.length;
    if (
      (atEnd && end.offset <= 0) ||
      (atStart && leaf.text.length > 0 && start.offset >= leaf.text.length) ||
      (to <= from && leaf.text.length > 0)
    ) {
      continue;
    }
    if (to < leaf.text.length || from > 0) didSplit = true;
    const marked = markLeafRange(
      draft,
      p,
      leaf.text.length,
      from,
      to,
      patch,
      root
    );
    if (atStart && from > 0) {
      nextStartPt = { offset: 0, path: marked };
      const splitDepth = start.path.length - 1;
      if (
        nextEndPt.path.length > splitDepth &&
        start.path
          .slice(0, splitDepth)
          .every((v, idx) => v === nextEndPt.path[idx]) &&
        nextEndPt.path[splitDepth] >= start.path[splitDepth]
      ) {
        const shifted = nextEndPt.path.slice();
        shifted[splitDepth] += 1;
        nextEndPt = { offset: nextEndPt.offset, path: shifted };
      }
    }
    trackLeafParent(draft, touched, marked);
  }
  if (didSplit) selectRange(nextStartPt, nextEndPt);
  mergeTouchedLeafParents(draft, touched, root);
};

export const marksAdd = (
  tx: Transaction,
  keyOrMap: string | Readonly<Record<string, unknown>>,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  const patch: Record<string, unknown> = isString(keyOrMap)
    ? { [keyOrMap]: value }
    : { ...keyOrMap };
  const cells = selectedCells(draft.curSel, getNode.bind(null, draft));
  if (cells) {
    for (const at of cells.paths) {
      nodesSet(tx, patch, {
        at,
        match: (node: Descendant, path: Path) =>
          isTextNode(node) && acceptsMarks(draft, path, cells.root),
        root: cells.root,
      });
    }
    return;
  }
  const patchStored = (next: Record<string, unknown>, keepEmpty = false) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    tx.setStoredMarks(Object.keys(next).length || keepEmpty ? next : null);
  };
  if (draft.curSel?.kind !== 'text') {
    patchStored({ ...draft.curStoredMarks });
    return;
  }
  const sel = draft.curSel;
  const [start, end] = orderRangePoints(sel.anchor, sel.focus);
  const backward = start !== sel.anchor;
  const samePath = pathCompare(start.path, end.path) === 0;
  if (
    samePath &&
    !acceptsMarks(draft, start.path, sel.root) &&
    !Object.hasOwn(patch, 'authored')
  ) {
    return;
  }
  if (samePath && start.offset === end.offset) {
    const parent =
      start.path.length >= 2
        ? getNode(draft, start.path.slice(0, -1), sel.root)
        : null;
    if (
      isElementNode(parent) &&
      draft.activeSchema.nodes.get(parent.type)?.markableVoid
    ) {
      tx.setLeafMarks(start.path, patch, sel.root);
      return;
    }
    const leaf = getNode(draft, start.path, sel.root);
    const marks = isTextNode(leaf) ? extractLeafMarks(leaf) : {};
    patchStored(
      draft.curStoredMarks === null ? marks : { ...draft.curStoredMarks },
      Object.keys(marks).length > 0
    );
    return;
  }
  applyRangeMarkPatch(tx, draft, start, end, patch, sel.root, {
    backward,
    reselect: true,
    respectAcceptsMarks: true,
  });
};

export const marksRemove = (tx: Transaction, key: string) => {
  const draft = getTxDraft(tx);
  if (
    draft.curSel?.kind !== 'text' &&
    !selectedCells(draft.curSel, getNode.bind(null, draft)) &&
    !draft.curStoredMarks
  ) {
    return;
  }
  marksAdd(tx, { [key]: undefined });
};

export const marksSet = (
  tx: Transaction,
  path: Path,
  marks: Readonly<Record<string, unknown>>,
  root?: string
) => tx.setLeafMarks(path, marks, root);

export const marksSetStored = (
  tx: Transaction,
  marks: Readonly<Record<string, unknown>> | null
) => tx.setStoredMarks(marks);

export const marksToggle = (
  tx: Transaction,
  key: string,
  value: unknown = true
) => {
  const draft = getTxDraft(tx);
  const sel = draft.curSel;
  if (sel?.kind !== 'text') {
    if (draft.curStoredMarks?.[key] === value) marksRemove(tx, key);
    else marksAdd(tx, key, value);
    return;
  }
  const cmp = pathCompare(sel.anchor.path, sel.focus.path);
  if (cmp === 0 && sel.anchor.offset === sel.focus.offset) {
    if (key !== 'authored' && !acceptsMarks(draft, sel.anchor.path, sel.root)) {
      return;
    }
    const leaf =
      draft.curStoredMarks === null
        ? getNode(draft, sel.anchor.path, sel.root)
        : null;
    const base: Record<string, unknown> = isTextNode(leaf)
      ? extractLeafMarks(leaf)
      : { ...draft.curStoredMarks };
    if (base[key] === value) delete base[key];
    else base[key] = value;
    tx.setStoredMarks(base);
    return;
  }
  const [start, end] = orderRangePoints(sel.anchor, sel.focus);
  let activeLeaf: Descendant | null = getNode(draft, start.path, sel.root);
  if (
    cmp !== 0 &&
    isTextNode(activeLeaf) &&
    activeLeaf.text.length &&
    (start.offset >= activeLeaf.text.length ||
      !acceptsMarks(draft, start.path, sel.root))
  ) {
    activeLeaf =
      findFirstRangeLeaf(
        nodesEntries(tx, { at: sel, root: sel.root }),
        start,
        end,
        (_n, p) =>
          pathCompare(p, start.path) > 0 && acceptsMarks(draft, p, sel.root)
      ) ?? activeLeaf;
  }
  if (isTextNode(activeLeaf) && activeLeaf[key] === value) marksRemove(tx, key);
  else marksAdd(tx, key, value);
};

export type SliceTransformHook = {
  readonly afterDuplicate?: (ctx: {
    readonly cloned: readonly Descendant[];
    readonly editor: Editor;
    readonly index: number;
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => void;
  readonly beforeDuplicate?: (ctx: {
    readonly editor: Editor;
    readonly nodes: readonly Descendant[];
    readonly parentPath: Path;
    readonly root: string | undefined;
    readonly tx: Transaction;
  }) => Path | false | undefined;
  readonly diffNodeId?: (node: ElementNode) => string | null;
  readonly onCopyRoot?: (items: Descendant[]) => Descendant[];
  readonly onMaxLengthTrim?: (
    pairs: ReadonlyArray<readonly [Descendant, readonly Descendant[]]>,
    nodes: readonly Descendant[]
  ) => readonly Descendant[];
  readonly rootKeyPrefix?: (
    key: string,
    nodes: readonly Descendant[],
    allocateId: () => string
  ) => string | undefined;
};

export function sliceTransformHooks(
  draft: TxDraft
): readonly SliceTransformHook[] {
  const out: SliceTransformHook[] = [];
  for (const { handle } of draft.params.kit?.pluginsOrdered ?? []) {
    const contribs = handle.spec.contributions;
    if (!Array.isArray(contribs)) continue;
    for (const item of contribs) {
      if (
        isObj(item) &&
        (isObj(item.point) || typeof item.point === 'function') &&
        (item.point as { readonly id?: unknown }).id === 'slice.transform' &&
        isObj(item.value)
      ) {
        out.push(item.value);
      }
    }
  }
  return out;
}

const syncProp = (
  dst: Record<string, unknown>,
  src: Record<string, unknown>,
  k: string
) => {
  if (src[k] !== undefined) dst[k] = src[k];
  else delete dst[k];
};

const getListKind = (el: ElementNode) =>
  getRichRuntimeHelpers()?.getListKind(el) ?? null;

const mapChildRootRefs = (
  list: readonly Descendant[],
  resolveRef: (
    ref: string,
    node: ElementNode,
    slot: string
  ) => string | undefined,
  transformEl?: (node: ElementNode) => ElementNode
): Descendant[] =>
  list.map((item) => {
    if (!isElementNode(item)) return transformEl ? cloneValue(item) : item;
    const node = transformEl ? transformEl(cloneValue(item)) : item;
    let nextCr: Record<string, string | undefined> | undefined;
    if (isObj(node.childRoots)) {
      for (const [slot, ref] of Object.entries(node.childRoots)) {
        const mapped = isString(ref) ? resolveRef(ref, node, slot) : undefined;
        if (mapped !== undefined) {
          (nextCr ??= { ...node.childRoots })[slot] = mapped;
        }
      }
    }
    const nextChildren = mapChildRootRefs(
      node.children,
      resolveRef,
      transformEl
    );
    return transformEl || nextCr || nextChildren !== node.children
      ? {
          ...node,
          ...(nextCr ? { childRoots: nextCr } : {}),
          children: nextChildren,
        }
      : node;
  });

const acceptsMarks = (draft: TxDraft, path: Path, root?: string) => {
  const parent = getNode(draft, path.slice(0, -1), root);
  return (
    !isElementNode(parent) ||
    draft.activeSchema.nodes.get(parent.type)?.marks?.length !== 0
  );
};

export const copyWithRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  fork?: Map<string, string>
): Descendant[] => {
  const used = new Set([
    ...Object.keys(draft.curValue.roots ?? {}),
    ...(fork?.values() ?? []),
  ]);
  const copies: Array<readonly [string, Descendant[]]> = [];
  const retained = fork
    ? undefined
    : new Set(nodes.filter(isElementNode).map((n) => n.listId));
  const nestedLists = new Map<string, string>();
  const copyList = (list: readonly Descendant[]): Descendant[] =>
    mapChildRootRefs(
      list,
      (ref, node, slot) => {
        if (
          !isSafeObjectKey(ref) ||
          isSharedChildRootSlot(draft, node.type, slot)
        ) {
          return undefined;
        }
        const source = readRootSafe(draft.curValue.roots, ref);
        if (!source) return undefined;
        let key = fork?.get(ref);
        if (!key) {
          key = reserveRootKey(used, ref);
          fork?.set(ref, key);
          let children = applyCopyPropertyPolicies(draft, copyList(source));
          if (!fork) {
            for (const hook of sliceTransformHooks(draft)) {
              if (hook.onCopyRoot) children = hook.onCopyRoot(children);
            }
          }
          copies.push([key, children]);
        }
        return key;
      },
      (copy) => {
        if (retained && isString(copy.listId) && !retained.has(copy.listId)) {
          const id =
            nestedLists.get(copy.listId) ?? `list_${allocateElementId()}`;
          nestedLists.set(copy.listId, id);
          return { ...copy, listId: id };
        }
        return copy;
      }
    );
  const result = applyCopyPropertyPolicies(draft, copyList(nodes));
  for (const [key, children] of copies) createRoot(draft, key, children);
  return result;
};

export const sliceDelete = (
  tx: Transaction,
  opts?: Record<string, unknown>
) => {
  const draft = getTxDraft(tx);
  const targetSel = (opts?.at as Selection | undefined) ?? draft.curSel;
  if (!targetSel) return;
  if (targetSel.kind === 'text' || isRangeLike(targetSel)) {
    const textSel = targetSel as {
      readonly anchor: Point & { readonly root?: string };
      readonly focus: Point & { readonly root?: string };
      readonly root?: string;
    };
    const root = normalizeRoot(
      explicitRootOf(textSel) ?? trySelectionRoot(textSel)
    );
    deleteAndCollapse(draft, textSel, root, true, true, true, true);
  } else if (targetSel.kind === 'node') {
    removeSelectedPaths(
      draft,
      dedupeNodeSelectionPaths(targetSel.paths),
      explicitRootOf(targetSel)
    );
    tx.setSelection(null);
  }
};

export const sliceGet = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  const editor = draft.params.editor as Editor | undefined;
  return editor && draft.curSel
    ? editor.read.slice.export({ at: draft.curSel })
    : { content: [], openEnd: 0, openStart: 0 };
};

export const sliceReplace = (
  tx: Transaction,
  slice: any,
  opts?: Record<string, unknown>
): boolean => {
  const draft = getTxDraft(tx);
  if (!isObj(slice)) return false;
  let rawNodes: readonly Descendant[] = Array.isArray(slice.content)
    ? slice.content
    : Array.isArray(slice.fragment)
      ? slice.fragment
      : [];
  const rawAt = opts?.at;
  const targetSel: Selection | null | undefined =
    isPointLike(rawAt) && !('anchor' in rawAt) && !('kind' in rawAt)
      ? {
          anchor: { offset: rawAt.offset, path: rawAt.path },
          focus: { offset: rawAt.offset, path: rawAt.path },
          kind: 'text',
          ...optRoot(explicitRootOf(rawAt)),
        }
      : ((rawAt as Selection | undefined) ?? draft.curSel);
  const selRoot =
    explicitRootOf(opts) ??
    explicitRootOf(targetSel) ??
    (targetSel && 'anchor' in targetSel
      ? explicitRootOf(targetSel.anchor)
      : undefined);

  if (draft.params.maxLength !== undefined) {
    const released =
      targetSel?.kind === 'node'
        ? dedupeNodeSelectionPaths(targetSel.paths).reduce(
            (s, p) => s + textString(tx, p, selRoot).length,
            0
          )
        : targetSel?.kind === 'text'
          ? textString(tx, targetSel, selRoot).length
          : 0;
    let rem = Math.max(
      0,
      draft.params.maxLength - rootTextLength(draft, selRoot) + released
    );
    const trim = (node: Descendant): Descendant[] => {
      if (isTextNode(node)) {
        const text = node.text.slice(0, rem);
        rem -= text.length;
        return text === node.text ? [node] : text ? [{ ...node, text }] : [];
      }
      if (!rem && collectNodeText(node).length) return [];
      const children = node.children.flatMap(trim);
      return children.length || !node.children.length
        ? [{ ...node, children }]
        : [];
    };
    const hooks = sliceTransformHooks(draft);
    const pairs: Array<readonly [Descendant, readonly Descendant[]]> = [];
    rawNodes = rawNodes.flatMap((node) => {
      const kept = trim(node);
      if (hooks.length) pairs.push([node, kept]);
      return kept;
    });
    for (const hook of hooks) {
      if (hook.onMaxLengthTrim) {
        rawNodes = hook.onMaxLengthTrim(pairs, rawNodes);
      }
    }
    if (!rawNodes.length) return false;
  }

  const originalCount = Array.isArray(slice.content)
    ? slice.content.length
    : rawNodes.length;
  if (
    isNumber(slice.openStart) &&
    slice.openStart > 1 &&
    rawNodes.length === 1 &&
    isElementNode(rawNodes[0]) &&
    rawNodes[0].type === 'blockquote' &&
    rawNodes[0].children.some((n) => isElementNode(n) && n.listType)
  ) {
    rawNodes = rawNodes[0].children;
  }

  const rootKeyMap = new Map<string, string>();
  const rewrite = (list: readonly Descendant[]) =>
    applyCopyPropertyPolicies(
      draft,
      rootKeyMap.size
        ? mapChildRootRefs(cloneValue(list), (ref) => rootKeyMap.get(ref))
        : cloneValue(list as Descendant[])
    );

  if (isObj(slice.roots)) {
    const sliceRoots = slice.roots;
    const listSlice =
      Array.isArray(slice.content) &&
      slice.content.some((n: Descendant) => isElementNode(n) && n.listType);
    const shared = new Set<string>();
    visitAllRootRefs(rawNodes, sliceRoots, (ref, node, slot) => {
      if (isSharedChildRootSlot(draft, node.type, slot)) shared.add(ref);
    });
    const used = new Set(Object.keys(draft.curValue.roots ?? {}));
    const reserved = new Set(Object.keys(sliceRoots));
    const toCreate: Array<readonly [string, readonly Descendant[]]> = [];
    const hooks = sliceTransformHooks(draft);
    for (const [key, rootNodes] of Object.entries(sliceRoots)) {
      if (!isSafeObjectKey(key) || !Array.isArray(rootNodes)) continue;
      if ((!listSlice || shared.has(key)) && !used.has(key)) {
        used.add(key);
        toCreate.push([key, rootNodes]);
      } else if (!shared.has(key)) {
        let prefix = listSlice ? `${key}:copy` : undefined;
        if (!prefix) {
          for (const hook of hooks) {
            prefix = hook.rootKeyPrefix?.(key, rootNodes, allocateElementId);
            if (prefix) break;
          }
        }
        const fresh = reserveRootKey(
          used,
          prefix ?? key,
          listSlice ? 1 : 2,
          reserved
        );
        rootKeyMap.set(key, fresh);
        toCreate.push([fresh, rootNodes]);
      }
    }
    for (const [key, rootNodes] of toCreate) {
      rootsCreate(tx, key, rewrite(rootNodes));
    }
  }
  if (!rawNodes.length) return false;
  const nodes = coalesceAdjacentLeaves(rewrite(rawNodes));
  const proposing = beginSuggestion(draft);
  const schema = draft.activeSchema;
  const isInlineOrText = (n: Descendant): boolean =>
    isTextNode(n) || isInline(draft, n);
  const isMergeable = (
    n: Descendant | null | undefined,
    allowObj = false
  ): n is ElementNode =>
    Boolean(
      isElementNode(n) &&
      !schema.isVoid(n.type) &&
      !schema.isInline(n.type) &&
      (allowObj || !schema.isObject(n.type)) &&
      n.children.length > 0 &&
      n.children.every(isInlineOrText)
    );

  if (targetSel && (targetSel.kind === 'text' || isRangeLike(targetSel))) {
    const textSel = targetSel as {
      readonly anchor: Point & { readonly root?: string };
      readonly focus: Point & { readonly root?: string };
      readonly root?: string;
    };
    const root = selRoot ?? textSel.root ?? trySelectionRoot(textSel);
    const activeStoredMarks = draft.curStoredMarks;
    const isExpanded = isRangeExpanded(textSel.anchor, textSel.focus);
    const wasWholeRoot =
      !proposing &&
      isExpanded &&
      coversWholeRoot(draft, textSel.anchor, textSel.focus, root);
    let pt = textSel.anchor;
    if (isExpanded) {
      const collapsed = collapseExpandedRange(
        tx,
        draft,
        textSel,
        root,
        proposing
      );
      if (proposing && !collapsed) return false;
      pt = collapsed ?? pt;
    }
    if (wasWholeRoot) {
      resetWholeRootBlock(draft, root);
      pt = pointsStart(tx, [0], root) ?? pt;
    }

    if (nodes.every(isTextNode)) {
      const combined = nodes.map((n) => n.text).join('');
      if (combined) {
        if (activeStoredMarks !== null) {
          setCollapsedSelection(draft, pt, root);
          tx.setStoredMarks(activeStoredMarks);
          insertTextAtSelection(draft, combined, { root });
        } else {
          tx.insertText(pt.path, pt.offset, combined, root);
          setCollapsedSelection(
            draft,
            { offset: pt.offset + combined.length, path: pt.path },
            root
          );
        }
      }
      return true;
    }
    if (nodes.every(isInlineOrText)) {
      insertInlineSliceAtPoint(draft, pt, nodes, root);
      return true;
    }

    const blockPath =
      pt.path.length > 1 ? pt.path.slice(0, -1) : [pt.path[0] ?? 0];
    const parentPath = blockPath.slice(0, -1);
    const blockIdx = blockPath.at(-1) ?? 0;
    const curBlock = getNode(draft, blockPath, root);
    const isEmptyBlock =
      isElementNode(curBlock) &&
      !schema.isVoid(curBlock.type) &&
      !schema.isInline(curBlock.type) &&
      curBlock.children.length === 1 &&
      isTextNode(curBlock.children[0]) &&
      !curBlock.children[0].text.length;
    const isEmptyPara =
      isEmptyBlock && (curBlock.type === 'paragraph' || curBlock.type === 'p');
    const first = nodes[0];
    const openStart = isNumber(slice.openStart) ? slice.openStart : 0;
    const openEnd = isNumber(slice.openEnd) ? slice.openEnd : 0;
    const single = nodes.length === 1 && isElementNode(first) ? first : null;

    if (single && isMergeable(single, true)) {
      const openBlock =
        (openStart > 0 || openEnd > 0) &&
        (!isEmptyPara || (single.listType && originalCount === 1)) &&
        !schema.isObject(single.type);
      const plainPara =
        (single.type === 'paragraph' || single.type === 'p') &&
        Object.keys(single).every(
          (k) =>
            k === 'type' ||
            k === 'children' ||
            k === 'id' ||
            single[k] === undefined
        ) &&
        isElementNode(curBlock) &&
        !isEmptyBlock &&
        curBlock.children.every(isInlineOrText);
      if (openBlock || plainPara) {
        insertInlineSliceAtPoint(draft, pt, single.children, root);
        return true;
      }
    }
    if (
      proposing &&
      single?.type === 'paragraph' &&
      single.children.every(isTextNode) &&
      !isEmptyPara &&
      isElementNode(curBlock) &&
      curBlock.type === 'paragraph'
    ) {
      const inlineNodes = single.children.filter(
        (c) => isTextNode(c) && c.text.length > 0
      );
      if (inlineNodes.length) {
        const idx = splitForInsertion(draft, pt, root);
        tx.insertNodes(blockPath, idx, inlineNodes, root);
        selectEdge(draft, [...blockPath, idx + inlineNodes.length - 1], root);
      }
      return true;
    }

    const rootPrefixLen =
      !parentPath.length && (!root || root === 'main')
        ? (schema.rootConstraint?.prefix.length ?? 0)
        : 0;
    const inPrefix = rootPrefixLen > 0 && blockIdx < rootPrefixLen;

    const rebaseList = (
      sliceNodes: readonly Descendant[],
      target: Descendant | null | undefined,
      outside = false
    ): readonly Descendant[] =>
      getRichRuntimeHelpers()?.rebaseList(
        draft,
        sliceNodes,
        target,
        parentPath,
        blockIdx,
        root,
        isEmptyBlock,
        inPrefix,
        outside
      ) ?? sliceNodes;

    if (
      isEmptyBlock &&
      openStart &&
      nodes.length === 1 &&
      originalCount > 1 &&
      isElementNode(first) &&
      !schema.isObject(first.type) &&
      !collectNodeText(first)
    ) {
      return false;
    }
    const parent = parentPath.length
      ? getNode(draft, parentPath, root)
      : undefined;
    if (
      isEmptyBlock &&
      isElementNode(parent) &&
      isElementNode(first) &&
      getListKind(first) &&
      !schema.canPlace(nodes, { parent, replace: true })
    ) {
      const at = (parentPath.at(-1) ?? 0) + 1;
      const outer = parentPath.slice(0, -1);
      const landed = rebaseList(nodes, null, true);
      if (
        !outer.length &&
        landed.some(
          (n) => isElementNode(n) && !schema.allowsElementType('root', n.type)
        )
      ) {
        return false;
      }
      tx.insertNodes(outer, at, landed, root);
      selectEdge(draft, [...outer, at + landed.length - 1], root);
      return true;
    }

    const rebased = [...rebaseList(nodes, curBlock)];
    const head = rebased[0];
    const listHead = isElementNode(head) && Boolean(getListKind(head));
    const keepTarget =
      isEmptyBlock &&
      isElementNode(curBlock) &&
      isElementNode(head) &&
      openStart > 0 &&
      head.children.every(isInlineOrText) &&
      (inPrefix ||
        (!parentPath.length && !schema.allowsElementType('root', head.type)) ||
        !listHead ||
        (Boolean(head.childRoots) && !slice.roots));
    if (keepTarget) rebased[0] = { ...curBlock, children: head.children };
    else if (
      listHead &&
      isEmptyBlock &&
      isElementNode(curBlock) &&
      !head.id &&
      curBlock.id
    ) {
      rebased[0] = {
        ...head,
        id: curBlock.id,
        ...(curBlock.textAlign ? { textAlign: curBlock.textAlign } : {}),
      };
    }

    const violatesRoot = (delta: number) =>
      !parentPath.length &&
      (!root || root === 'main') &&
      (rebased.some(
        (n) => isElementNode(n) && !schema.allowsElementType('root', n.type)
      ) ||
        (isNumber(schema.rootMax) &&
          getRootChildren(draft, root).length + delta > schema.rootMax));

    const startsNonText =
      isElementNode(first) &&
      !schema.isInline(first.type) &&
      (schema.isVoid(first.type) ||
        schema.isObject(first.type) ||
        first.type === 'image' ||
        first.type === 'img' ||
        !first.children.every(isInlineOrText));

    if (
      (keepTarget || !inPrefix) &&
      (isEmptyPara ||
        (isEmptyBlock && (startsNonText || listHead || keepTarget)))
    ) {
      if (violatesRoot(rebased.length - 1)) return false;
      if (keepTarget && isElementNode(head)) {
        nodesReplaceChildren(tx, head.children, { at: blockPath, root });
        if (rebased.length > 1) {
          tx.insertNodes(parentPath, blockIdx + 1, rebased.slice(1), root);
        }
      } else {
        nodesReplace(tx, rebased, { at: blockPath, root });
      }
      selectEdge(draft, [...parentPath, blockIdx + rebased.length - 1], root);
      return true;
    }

    if (
      !inPrefix &&
      isMergeable(curBlock) &&
      (rebased.length > 1 || !isMergeable(rebased[0]))
    ) {
      const atEdge = (edge: Point | null) =>
        Boolean(edge && !isRangeExpanded(pt, edge));
      const atStart = atEdge(pointsStart(tx, blockPath, root));
      const atEnd = atEdge(pointsEnd(tx, blockPath, root));
      const split = !atStart && !atEnd;
      const last = rebased.at(-1);
      const multi = rebased.length > 1;
      const mergeLast = multi && (atStart || split) && isMergeable(last);
      const mergeFirst =
        multi &&
        (split || (atEnd && !mergeLast)) &&
        isMergeable(head) &&
        (split ||
          openStart ||
          !isElementNode(last) ||
          !schema.getElementSlicePolicy?.(last.type)?.endMatter);
      if (mergeFirst || mergeLast || (split && !multi)) {
        const middle = multi
          ? rebased.slice(mergeFirst ? 1 : 0, mergeLast ? -1 : undefined)
          : rebased;
        if (violatesRoot(middle.length + (split ? 1 : 0))) return false;
        if (split) tx.splitNode(pt.path, pt.offset, undefined, root);
        if (mergeFirst) {
          const end = split ? pointsEnd(tx, blockPath, root) : pt;
          if (end) insertInlineSliceAtPoint(draft, end, head.children, root);
        }
        const index = blockIdx + (split || mergeFirst ? 1 : 0);
        if (middle.length) tx.insertNodes(parentPath, index, middle, root);
        const right = index + middle.length;
        if (mergeLast) {
          const start = pointsStart(tx, [...parentPath, right], root);
          if (start) {
            insertInlineSliceAtPoint(draft, start, last.children, root);
          }
        } else selectEdge(draft, [...parentPath, right - 1], root);
        return true;
      }
    }

    if (violatesRoot(rebased.length)) return false;
    const insertIdx = inPrefix
      ? Math.max(blockIdx + 1, rootPrefixLen)
      : pt.offset === 0 &&
          pt.path.at(-1) === 0 &&
          !isEmptyBlock &&
          !openStart &&
          !openEnd
        ? blockIdx
        : blockIdx + 1;
    tx.insertNodes(parentPath, insertIdx, rebased, root);
    selectEdge(draft, [...parentPath, insertIdx + rebased.length - 1], root);
    return true;
  }

  if (
    targetSel?.kind === 'grid' &&
    getRichRuntimeHelpers()?.replaceGridSlice(
      tx,
      draft,
      targetSel,
      nodes,
      selRoot
    )
  ) {
    return true;
  }

  if (targetSel?.kind === 'node' && targetSel.paths.length) {
    const deduped = dedupeNodeSelectionPaths(targetSel.paths);
    if (!deduped.length) return false;
    const firstPath = deduped[0];
    const parentPath = firstPath.slice(0, -1);
    const insertIdx = firstPath.at(-1) ?? 0;
    const dest = getNode(draft, firstPath, selRoot);
    const first = nodes[0];
    let inserted: readonly Descendant[] = nodes;
    if (isElementNode(dest) && isElementNode(first) && first.listType) {
      if (slice.openStart && nodes.length === 1 && !collectNodeText(dest)) {
        inserted = [{ ...dest, children: first.children }];
      } else if (dest.listType === first.listType) {
        const join = (n: Descendant): Descendant => {
          if (!isElementNode(n)) return n;
          const out: ElementNode & { listId?: unknown } = {
            ...n,
            children: n.children.map(join),
          };
          if (n.listType && n.listId === first.listId) {
            syncProp(out, dest, 'listId');
          }
          return out;
        };
        inserted = nodes.map(join);
      }
    }
    const parentNode = parentPath.length
      ? getNode(draft, parentPath, selRoot)
      : null;
    const allows = (type: string) =>
      inserted.every(
        (n) => !isElementNode(n) || schema.allowsElementType(type, n.type)
      );
    let targetPath: Path = parentPath;
    let at = insertIdx;
    if (isElementNode(parentNode) && !allows(parentNode.type)) {
      if (
        deduped.length !== 1 ||
        !isElementNode(dest) ||
        schema.isVoid(dest.type) ||
        !allows(dest.type)
      ) {
        return canInsertNodesAt(draft, parentPath, inserted, selRoot);
      }
      tx.removeNodes(firstPath, 0, dest.children.length, selRoot);
      targetPath = firstPath;
      at = 0;
    } else {
      removeSelectedPaths(draft, deduped, selRoot);
    }
    tx.insertNodes(targetPath, at, inserted, selRoot);
    selectEdge(draft, [...targetPath, at + inserted.length - 1], selRoot);
    return true;
  }

  tx.insertNodes([], getRootChildren(draft, selRoot).length, nodes, selRoot);
  return true;
};

const skipProp = (target: ElementNode, k: string) =>
  k === 'children' || (target.id === undefined && k === 'id');

export const nodesEqual = (
  a: Descendant | undefined,
  b: Descendant | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  if (!isElementNode(a) || !isElementNode(b)) return sameValue(a, b);
  return (
    a.type === b.type &&
    a.children.length === b.children.length &&
    Object.keys(a).every(
      (k) => skipProp(b, k) || (Object.hasOwn(b, k) && sameValue(a[k], b[k]))
    ) &&
    Object.keys(b).every((k) => skipProp(b, k) || Object.hasOwn(a, k)) &&
    a.children.every((c, i) => nodesEqual(c, b.children[i]))
  );
};

const collectPatch = (
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  skip?: (k: string) => boolean
) => {
  const patch: Record<string, unknown> = {};
  diffRecordMaps(
    prev,
    next,
    (k) => {
      if (!skip?.(k)) patch[k] = undefined;
    },
    (k, v) => {
      if (!skip?.(k)) patch[k] = v;
    }
  );
  return Object.keys(patch).length ? patch : null;
};

export const diffChildList = (
  draft: TxDraft,
  parentPath: Path,
  getPrev: (index: number) => Descendant | undefined,
  prevLen: number,
  nextList: readonly Descendant[],
  root: string | undefined,
  allowInPlacePatch: boolean
): void => {
  const tx = draft.txHandle;
  const nextLen = nextList.length;
  const minLen = Math.min(prevLen, nextLen);
  let prefix = 0;
  while (prefix < minLen && nodesEqual(getPrev(prefix), nextList[prefix])) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    nodesEqual(getPrev(prevLen - 1 - suffix), nextList[nextLen - 1 - suffix])
  ) {
    suffix += 1;
  }
  const removeCount = prevLen - prefix - suffix;
  const insertSlice = nextList.slice(prefix, nextLen - suffix);
  if (!removeCount && !insertSlice.length) return;
  if (
    removeCount > 0 &&
    insertSlice.length > 0 &&
    removeCount <= 512 &&
    insertSlice.length <= 512
  ) {
    const idHooks = sliceTransformHooks(draft)
      .map((h) => h.diffNodeId)
      .filter((fn): fn is (el: ElementNode) => string | null => Boolean(fn));
    const nodeId = (n: Descendant): string | null => {
      if (!isElementNode(n)) return null;
      const direct = nonEmptyString(n.id);
      if (direct) return direct;
      for (const fn of idHooks) {
        const custom = fn(n);
        if (custom) return custom;
      }
      return null;
    };
    const oldSpan = Array.from({ length: removeCount }, (_, i) =>
      getPrev(prefix + i)
    ).filter((n): n is Descendant => n !== undefined);
    const usedOld = new Set<number>();
    const matchForInsert = new Array<number>(insertSlice.length).fill(-1);
    const matchNeedsPatch = new Set<number>();
    const matchSpan = (mode: 'content' | 'exact' | 'patch') => {
      for (
        let j = 0;
        j < insertSlice.length && usedOld.size < oldSpan.length;
        j += 1
      ) {
        if (matchForInsert[j] !== -1) continue;
        const target = insertSlice[j];
        const id = mode === 'content' ? null : nodeId(target);
        if (mode !== 'content' && id === null) continue;
        for (let i = 0; i < oldSpan.length; i += 1) {
          if (usedOld.has(i) || (id !== null && nodeId(oldSpan[i]) !== id)) {
            continue;
          }
          if (mode === 'patch') matchNeedsPatch.add(j);
          else if (!nodesEqual(oldSpan[i], target)) continue;
          usedOld.add(i);
          matchForInsert[j] = i;
          break;
        }
      }
    };
    matchSpan('exact');
    matchSpan('content');
    if (allowInPlacePatch && root !== undefined) {
      matchSpan('patch');
      if (oldSpan.length === insertSlice.length) {
        for (let j = 0; j < insertSlice.length; j += 1) {
          const cand = oldSpan[j];
          const target = insertSlice[j];
          if (
            matchForInsert[j] !== -1 ||
            usedOld.has(j) ||
            !isElementNode(cand) ||
            !isElementNode(target)
          ) {
            continue;
          }
          const [a, b] = [nodeId(cand), nodeId(target)];
          if (a !== null && b !== null && a !== b) continue;
          usedOld.add(j);
          matchForInsert[j] = j;
          matchNeedsPatch.add(j);
        }
      }
    }
    if (usedOld.size) {
      const liveIds = oldSpan.map((_, i) => i);
      for (let k = liveIds.length - 1; k >= 0;) {
        if (usedOld.has(liveIds[k])) {
          k -= 1;
          continue;
        }
        let s = k;
        while (s > 0 && !usedOld.has(liveIds[s - 1])) s -= 1;
        tx.removeNodes(parentPath, prefix + s, k - s + 1, root);
        liveIds.splice(s, k - s + 1);
        k = s - 1;
      }
      insertSlice.forEach((node, j) => {
        const m = matchForInsert[j];
        if (m !== -1) {
          const cur = liveIds.indexOf(m);
          if (cur !== -1 && cur !== j) {
            tx.moveNode(
              [...parentPath, prefix + cur],
              [...parentPath, prefix + j],
              root,
              root
            );
            liveIds.splice(j, 0, liveIds.splice(cur, 1)[0]);
          }
        } else {
          tx.insertNodes(parentPath, prefix + j, [node], root);
          liveIds.splice(j, 0, -1);
        }
      });
      if (allowInPlacePatch && root !== undefined) {
        for (const j of matchNeedsPatch) {
          const m = matchForInsert[j];
          if (m !== -1) {
            const path = [...parentPath, prefix + j];
            const prevEl = oldSpan[m] as ElementNode;
            const nextEl = insertSlice[j] as ElementNode;
            const patch = collectPatch(prevEl, nextEl, (k) =>
              skipProp(nextEl, k)
            );
            if (patch) tx.setNodeProps(path, patch, root);
            diffChildList(
              draft,
              path,
              (i) => prevEl.children[i],
              prevEl.children.length,
              nextEl.children,
              root,
              true
            );
          }
        }
      }
      return;
    }
  }
  if (removeCount > 0) tx.removeNodes(parentPath, prefix, removeCount, root);
  if (insertSlice.length) tx.insertNodes(parentPath, prefix, insertSlice, root);
};

export const valueGet = (tx: Transaction) => getValue(getTxDraft(tx));

export const valueRepair = (tx: Transaction) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  draft.repairRequested = true;
};

export const valueReplace = (
  tx: Transaction,
  input: Parameters<Transaction['value']['replace']>[0]
) => {
  const draft = getTxDraft(tx);
  assertOpen(draft);
  const next = 'document' in input ? input.document : input;
  if ('document' in input) {
    assertEnvelopeSchema(input, draft.activeSchema.identity());
    draft.activeSchema.assertDocument(next, { unknown: 'preserve' });
  }
  if ('records' in next) validateSharedStateRecords(next.records);
  const standalone = draft.recordedSteps.length === 0;
  draft.valueReplaced = true;
  const doc = Array.isArray(next) ? null : (next as DocumentValue);
  draft.replacing = Boolean(doc && draft.params.ids);
  const nextDoc = doc && draft.params.ids ? draft.params.ids.fill(doc) : doc;
  const prevChunks = getDocMainChunks(draft.curValue);
  diffChildList(
    draft,
    [],
    (i) => chunkedGet(prevChunks, i),
    prevChunks.length,
    nextDoc ? nextDoc.children : (next as readonly Descendant[]),
    undefined,
    false
  );
  if (!nextDoc) {
    if (standalone) draft.replacementEnd = draft.recordedSteps.length;
    return;
  }
  const prevRoots = draft.curValue.roots ?? {};
  const nextRoots = nextDoc.roots ?? {};
  for (const rName of Object.keys(nextRoots)) {
    assertSafeObjectKey(rName, 'root name');
  }
  for (const rName of Object.keys(prevRoots)) {
    if (!Object.hasOwn(nextRoots, rName)) deleteRoot(draft, rName);
  }
  for (const [rName, nextRootNodes] of Object.entries(nextRoots)) {
    if (nextRootNodes === undefined) continue;
    if (!Object.hasOwn(prevRoots, rName)) {
      createRoot(draft, rName, nextRootNodes);
    } else if (prevRoots[rName] !== nextRootNodes) {
      const prevRootNodes = prevRoots[rName];
      diffChildList(
        draft,
        [],
        (i) => prevRootNodes[i],
        prevRootNodes.length,
        nextRootNodes,
        rName,
        true
      );
    }
  }
  const prevRecs = draft.curValue.records ?? {};
  const nextRecs = nextDoc.records ?? {};
  const retained =
    !('document' in input) &&
    !('records' in next) &&
    !tx.tags.has?.('collaboration-snapshot')
      ? (draft.params.editor as Editor | undefined)?.kit.schemaConfig?.records
      : undefined;
  for (const col of new Set([
    ...Object.keys(prevRecs),
    ...Object.keys(nextRecs),
  ])) {
    if (
      isObj(retained) &&
      (retained as Record<string, { onReplace?: string }>)[col]?.onReplace ===
        'retain'
    ) {
      continue;
    }
    diffRecordMaps(
      Object.hasOwn(prevRecs, col) ? prevRecs[col] : undefined,
      Object.hasOwn(nextRecs, col) ? nextRecs[col] : undefined,
      (id) => deleteRecord(draft, col, id),
      (id, val) => setRecord(draft, col, id, val)
    );
  }
  draft.replacing = false;
  draft.params.ids?.replace(draft.curValue);
  const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
  const metaPatch = collectPatch(draft.curValue.meta ?? EMPTY_META, {
    ...(isObj(rawMeta) ? rawMeta : {}),
    ...(isObj(nextDoc.meta) ? nextDoc.meta : {}),
  });
  if (metaPatch) setMeta(draft, metaPatch);
  const { selection } = input as { readonly selection?: Selection | null };
  if (selection !== undefined) tx.setSelection(selection);
  if (standalone) draft.replacementEnd = draft.recordedSteps.length;
};
