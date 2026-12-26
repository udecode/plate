import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  getOwn,
  hasSameLeafMarks,
  isSafeObjectKey,
  sameValue,
} from './clone';
import {
  captureStepNodeKeys,
  getDocRootNodes,
  VIEW_CARET_HOOKS,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { findEdgeTextPointIn } from './node-query';
import { asObject, failErr, failType, isString } from './plugin-utils';
import { countWork } from './ports';
import { isInline } from './repair';
import { applyTreePropertyDefaults, schemaError } from './schema';
import {
  mintRawPoint,
  rawChild,
  rawParent,
  rawParentAndIndex,
  type RawPath,
  type RawPoint,
  type RawStep,
} from './scope-coords';
import { explicitRootOf, resolveSelectionRoot } from './selection-root';
import { normalizeRoot } from './step-validate';
import { applyStep, getNodeAtDoc, mapSelection } from './steps';
import { INVALID_ROOT, isRangeLike } from './tx-delete';
import type { RecordCollectionRef, TxDraft } from './tx-types';
import {
  buildSplitBlockProps,
  copyOwnSafeProps,
  diffObjectPatch,
  EMPTY_META,
  findLockedUnknownChildRootNode,
  isUnknownPreserveSchema,
  readRecordSafe,
  readRootSafe,
  resolveCollectionKey,
} from './tx-utils';
import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Step,
} from './types';

export { isSetContentRoot, isSetRootInDoc } from './set-root-storage';

const { entries: objEntries, hasOwn, keys: objKeys } = Object;

export const isSharedChildRootSlot = (
  draft: TxDraft,
  elType: string,
  slot: string
) =>
  asObject(getOwn(draft.activeSchema.getElementContentRoots(elType), slot))
    ?.ownership === 'shared';

const walkChildRefs = (
  nodes: readonly Descendant[],
  visit: (ref: string, node: ElementNode, slot: string) => void
): void => {
  for (const n of nodes) {
    if (!isElementNode(n)) continue;
    if (n.childRoots) {
      for (const [slot, ref] of objEntries(n.childRoots)) {
        if (isString(ref)) visit(ref, n, slot);
      }
    }
    if (n.children.length) walkChildRefs(n.children, visit);
  }
};

export const collectExclusiveChildRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  out: Set<string>
): void =>
  walkChildRefs(nodes, (ref, node, slot) => {
    if (
      isSafeObjectKey(ref) &&
      !isSharedChildRootSlot(draft, node.type, slot)
    ) {
      out.add(ref);
    }
  });

export const gcOrphanedChildRoots = (draft: TxDraft): void => {
  while (draft.removedChildRootCandidates?.size && draft.curValue.roots) {
    const cands = draft.removedChildRootCandidates;
    const refs = new Set<string>();
    walkChildRefs(draft.curValue.children, (r) => refs.add(r));
    for (const [owner, list] of objEntries(draft.curValue.roots)) {
      if (Array.isArray(list)) {
        walkChildRefs(list, (r) => {
          if (r !== owner) refs.add(r);
        });
      }
    }
    const del: string[] = [];
    for (const c of cands) {
      if (!hasOwn(draft.curValue.roots, c)) cands.delete(c);
      else if (!refs.has(c)) del.push(c);
    }
    if (!del.length) break;
    for (const rn of del) {
      const prev = readRootSafe(draft.curValue.roots, rn);
      if (prev) collectExclusiveChildRoots(draft, prev, cands);
      cands.delete(rn);
      deleteRoot(draft, rn);
    }
  }
};

export const assertOpen = (draft: TxDraft) => {
  if (draft.sealed) failErr('Transaction handle cannot be used after commit');
};

export const getNode = (
  draft: TxDraft,
  path: RawPath,
  root?: string
): Descendant | null => getNodeAtDoc(draft.curValue, path, normalizeRoot(root));

export const getRootChildren = (
  draft: TxDraft,
  root?: string
): readonly Descendant[] =>
  getDocRootNodes(draft.curValue, normalizeRoot(root));

export const childrenAt = (
  draft: TxDraft,
  path: RawPath,
  root?: string
): readonly Descendant[] => {
  if (!path.length) return getRootChildren(draft, root);
  const n = getNode(draft, path, root);
  return isElementNode(n) ? n.children : [];
};

export const getDefaultBlockType = (draft: TxDraft) =>
  draft.activeSchema.nodes.has('paragraph') ||
  !draft.activeSchema.nodes.has('p')
    ? 'paragraph'
    : 'p';

export const resolveTxTarget = (
  draft: TxDraft,
  rawOptRoot?: string,
  rawAt?: unknown
): string | undefined | typeof INVALID_ROOT => {
  const optVal = normalizeRoot(rawOptRoot);
  if (isRangeLike(rawAt)) {
    const outerVal = normalizeRoot(rawAt.root);
    let rangeRoot: string | undefined;
    try {
      rangeRoot = normalizeRoot(resolveSelectionRoot(rawAt));
    } catch {
      return INVALID_ROOT;
    }
    const eff = rangeRoot ?? outerVal ?? optVal;
    return (rawAt.root !== undefined && eff !== outerVal) ||
      (rawOptRoot !== undefined && eff !== optVal)
      ? INVALID_ROOT
      : eff;
  }
  const reqRoot = Array.isArray(rawAt) ? undefined : explicitRootOf(rawAt);
  if (reqRoot !== undefined) {
    const atRoot = normalizeRoot(reqRoot);
    return rawOptRoot !== undefined && optVal !== atRoot
      ? INVALID_ROOT
      : atRoot;
  }
  if (rawOptRoot !== undefined) return optVal;
  return rawAt === undefined &&
    (draft.curSel?.kind === 'text' || draft.curSel?.kind === 'node')
    ? normalizeRoot(draft.curSel.root ?? undefined)
    : undefined;
};

export const matchingTextSelection = (
  draft: TxDraft,
  rawOptRoot: string | undefined,
  targetRoot: string | undefined
) =>
  draft.curSel?.kind === 'text' &&
  (rawOptRoot === undefined || targetRoot === normalizeRoot(draft.curSel.root))
    ? draft.curSel
    : null;

export const findEdgeTextPoint = (
  draft: TxDraft,
  targetPath: RawPath,
  isLast: boolean,
  root?: string
): RawPoint | null => {
  const pt = findEdgeTextPointIn(
    (p, r) => getNodeAtDoc(draft.curValue, p, normalizeRoot(r)),
    (r) => getRootChildren(draft, r),
    targetPath,
    isLast,
    normalizeRoot(root)
  );
  return pt ? mintRawPoint(pt) : null;
};

export const cloneInsertedNodes = (
  draft: TxDraft,
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.map((node) => {
    const tr = draft.params.onReplaceNode;
    if (typeof tr === 'object' && tr.hasNodeKey(node) && !tr.isLiveNode(node)) {
      return node;
    }
    if (!isElementNode(node)) return cloneValue(node);
    const { children, ...props } = node;
    return {
      ...cloneValue(props),
      children: cloneInsertedNodes(draft, children),
    };
  });

export const pushStep = (draft: TxDraft, step: RawStep) => {
  assertOpen(draft);
  if (step.kind === 'recordOp') {
    draft.activeSchema.validateRecord?.(step.collection, step.next);
  }
  let eff: Step = step;
  if (draft.activeSchema.hasPropertyDefaults) {
    const list =
      step.kind === 'spliceChildren' && step.insert.length
        ? step.insert
        : step.kind === 'rootOp' && step.op === 'create' && step.next?.length
          ? step.next
          : null;
    if (list) {
      const def = applyTreePropertyDefaults(list, draft.activeSchema);
      if (def !== list) {
        eff =
          step.kind === 'spliceChildren'
            ? { ...step, insert: def }
            : ({ ...step, next: def } as Step);
      }
    }
  }
  if (draft.params.ids && !draft.replacing) {
    eff = draft.params.ids.prepare(draft.curValue, eff);
  }
  if (eff.kind === 'setSelection') {
    draft.curSel = eff.next;
    if (draft.curSel && draft.params.editor) {
      VIEW_CARET_HOOKS.onPlace?.(draft.params.editor as Editor, draft.curSel);
    }
  } else {
    const prevValue = draft.curValue;
    draft.curValue = applyStep(prevValue, eff, draft.params.onReplaceNode);
    captureStepNodeKeys(draft, eff);
    draft.curSel = mapSelection(draft.curSel, eff);
    if (draft.txNodeIndex?.size) {
      draft.patchTxNodeIndex?.(
        draft.txNodeIndex,
        prevValue,
        draft.curValue,
        eff
      );
    }
  }
  draft.recordedSteps.push(eff);
  countWork('tx.step');
};

export const pushRootStep = (
  draft: TxDraft,
  step: RawStep,
  normRoot?: string
) =>
  pushStep(
    draft,
    (normRoot !== undefined ? { ...step, root: normRoot } : step) as RawStep
  );

export const spliceText = (
  draft: TxDraft,
  path: RawPath,
  offset: number,
  insert: string,
  root?: string,
  removed = ''
) =>
  pushRootStep(
    draft,
    { insert, kind: 'spliceText', offset, path, removed },
    root
  );

export const getRecordCollection = (
  draft: TxDraft,
  collection: RecordCollectionRef
) => getOwn(draft.curValue.records, resolveCollectionKey(collection));

export const canInsertNodesAt = (
  draft: TxDraft,
  path: RawPath,
  nodes: readonly Descendant[],
  root?: string
): boolean => {
  const nr = normalizeRoot(root);
  const parent = path.length ? getNode(draft, path, nr) : null;
  if (path.length ? !isElementNode(parent) : nr !== undefined) return true;
  const type = isElementNode(parent) ? parent.type : 'root';
  for (const n of nodes) {
    if (
      !isElementNode(n) ||
      draft.activeSchema.allowsElementType(type, n.type)
    ) {
      continue;
    }
    if (!path.length && draft.activeSchema.hasNamedRoots) {
      failType(`Element ${n.type} is not allowed in the document root.`);
    }
    if (nr && n.childRoots) {
      schemaError(`Element "${type}" cannot contain "${n.type}".`);
    }
    return false;
  }
  return true;
};

export const insertNodes = (
  draft: TxDraft,
  path: RawPath,
  index: number,
  nodes: readonly Descendant[],
  root?: string
) => {
  if (!nodes.length) return;
  const nr = normalizeRoot(root);
  if (!canInsertNodesAt(draft, path, nodes, nr)) return;
  pushRootStep(
    draft,
    {
      index,
      insert: cloneInsertedNodes(draft, nodes),
      kind: 'spliceChildren',
      path,
      removed: [],
    },
    nr
  );
};

export const removeNodes = (
  draft: TxDraft,
  path: RawPath,
  index: number,
  count: number,
  root?: string
) => {
  if (count <= 0) return;
  const nr = normalizeRoot(root);
  let removed: Descendant[];
  if (!path.length && nr === undefined) {
    const chunks = getDocMainChunks(draft.curValue);
    removed = [];
    for (
      let i = Math.max(0, index), end = Math.min(chunks.length, index + count);
      i < end;
      i += 1
    ) {
      const item = chunkedGet(chunks, i);
      if (item) removed.push(item);
    }
  } else {
    const parentChildren =
      !path.length && nr !== undefined
        ? readRootSafe(draft.curValue.roots, nr)
        : (getNode(draft, path, nr) as ElementNode | null)?.children;
    if (!parentChildren) return;
    removed = parentChildren.slice(index, index + count);
  }
  if (!removed.length) return;
  if (isUnknownPreserveSchema(draft.activeSchema)) {
    const locked = findLockedUnknownChildRootNode(removed, draft.activeSchema);
    if (locked) failErr(`Cannot delete preserved unknown "${locked.type}"`);
  }
  pushRootStep(
    draft,
    { index, insert: [], kind: 'spliceChildren', path, removed },
    nr
  );
  if (draft.curValue.roots) {
    collectExclusiveChildRoots(
      draft,
      removed,
      (draft.removedChildRootCandidates ??= new Set())
    );
  }
};

export const setNodeProps = (
  draft: TxDraft,
  path: RawPath,
  props: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const nr = normalizeRoot(root);
  const node = getNode(draft, path, nr);
  if (!node) return;
  let eff = props;
  if (
    isElementNode(node) &&
    isString(props.type) &&
    props.type &&
    props.type !== node.type
  ) {
    const parent = path.length > 1 ? getNode(draft, rawParent(path), nr) : null;
    if (
      (path.length === 1 &&
        nr === undefined &&
        !draft.activeSchema.allowsElementType('root', props.type)) ||
      (isElementNode(parent) &&
        !draft.activeSchema.allowsElementType(parent.type, props.type))
    ) {
      return;
    }
    if (
      draft.activeSchema.hasPropertyDefaults &&
      draft.activeSchema.applyNodePropertyDefaults
    ) {
      const cand = { ...node, ...props };
      const def = draft.activeSchema.applyNodePropertyDefaults(cand);
      if (def !== cand) {
        const merged: Record<string, unknown> = { ...props };
        const defRec: Readonly<Record<string, unknown>> = def;
        for (const k of objKeys(defRec)) {
          if (k !== 'children' && k !== 'type' && !hasOwn(cand, k)) {
            merged[k] = defRec[k];
          }
        }
        eff = merged;
      }
    }
  }
  const diff = diffObjectPatch(
    node,
    eff,
    'node prop key',
    (k, v) =>
      k !== 'children' &&
      k !== 'text' &&
      (k !== 'type' || (isElementNode(node) && isString(v) && Boolean(v)))
  );
  if (!diff.hasChanges) return;
  const lost = (k: string) => !sameValue(eff[k], diff.next[k]);
  if (
    draft.activeSchema.hasPropertyValidators &&
    isElementNode(node) &&
    objKeys(diff.next).some(lost)
  ) {
    draft.activeSchema.validateNodeProps?.({ ...node, ...eff }, (k) => {
      if (hasOwn(diff.next, k) && lost(k)) {
        schemaError(
          `Editor element property "${k}" fails custom property validation.`
        );
      }
    });
  }
  pushRootStep(
    draft,
    { kind: 'setProps', next: diff.next, path, prev: diff.prev },
    nr
  );
};

export const setMeta = (
  draft: TxDraft,
  patch: Readonly<Record<string, unknown>>
) => {
  const diff = diffObjectPatch(
    draft.curValue.meta ?? EMPTY_META,
    patch,
    'meta key'
  );
  if (diff.hasChanges) {
    pushStep(draft, { kind: 'setMeta', next: diff.next, prev: diff.prev });
  }
};

export const createRoot = (
  draft: TxDraft,
  name: string,
  children: readonly Descendant[] = [
    { children: [{ text: '' }], type: 'paragraph' },
  ]
) => {
  assertSafeObjectKey(name, 'root name');
  const prev = readRootSafe(draft.curValue.roots, name);
  pushStep(draft, {
    kind: 'rootOp',
    next: cloneInsertedNodes(draft, children),
    op: 'create',
    ...(prev !== undefined && { prev: cloneValue(prev) }),
    root: name,
  });
};

export const deleteRecord = (draft: TxDraft, collection: string, id: string) =>
  setRecord(draft, collection, id, undefined);

export const deleteRoot = (draft: TxDraft, name: string) => {
  const prev = readRootSafe(draft.curValue.roots, name);
  if (prev !== undefined) {
    pushStep(draft, { kind: 'rootOp', op: 'delete', prev, root: name });
  }
};

export const setLeafMarks = (
  draft: TxDraft,
  path: RawPath,
  marks: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const nr = normalizeRoot(root);
  const leaf = getNode(draft, path, nr);
  if (!isTextNode(leaf)) return;
  const diff = diffObjectPatch(
    leaf,
    marks,
    'mark key',
    (k) => k !== 'children' && k !== 'text' && k !== 'type'
  );
  if (diff.hasChanges) {
    pushRootStep(
      draft,
      { kind: 'setLeafMarks', next: diff.next, path, prev: diff.prev },
      nr
    );
  }
};

export const setRecord = (
  draft: TxDraft,
  collection: string,
  id: string,
  value: unknown
) => {
  const prev = readRecordSafe(draft.curValue.records, collection, id);
  if (prev === undefined && value === undefined) return;
  pushStep(draft, {
    collection,
    id,
    kind: 'recordOp',
    next: cloneValue(value),
    prev: cloneValue(prev),
  });
};

export const setStoredMarks = (
  draft: TxDraft,
  marks: Readonly<Record<string, unknown>> | null
) => {
  assertOpen(draft);
  draft.curStoredMarks = marks ? cloneValue(marks) : null;
};

export const splitLeaf = (
  draft: TxDraft,
  path: RawPath,
  position: number,
  root?: string
) => {
  const nr = normalizeRoot(root);
  const node = getNode(draft, path, nr);
  if (isTextNode(node)) {
    pushRootStep(
      draft,
      {
        kind: 'splitNode',
        path,
        position,
        props: copyOwnSafeProps(node, 'text'),
      },
      nr
    );
  }
};

export const moveNode = (
  draft: TxDraft,
  from: RawPath,
  to: RawPath,
  fromRoot?: string,
  toRoot?: string
) => {
  const nf = normalizeRoot(fromRoot);
  const nt = normalizeRoot(toRoot);
  pushStep(draft, {
    from,
    ...(nf !== undefined && { fromRoot: nf }),
    kind: 'moveNode',
    to,
    ...(nt !== undefined && { toRoot: nt }),
  });
};

export const splitNode = (
  draft: TxDraft,
  path: RawPath,
  position: number,
  props?: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const nr = normalizeRoot(root);
  const node = getNode(draft, path, nr);
  if (!node) return;
  let tPath: RawPath = path;
  let tPos = position;
  let tNode: ElementNode | null = isElementNode(node) ? node : null;
  if (isTextNode(node)) {
    splitLeaf(draft, path, position, nr);
    if (path.length < 2) return;
    const [bp, idx] = rawParentAndIndex(path);
    const bn = getNode(draft, bp, nr);
    tPath = bp;
    tPos = idx + 1;
    tNode = isElementNode(bn) ? bn : null;
  }
  pushRootStep(
    draft,
    {
      kind: 'splitNode',
      path: tPath,
      position: tPos,
      props: buildSplitBlockProps(tNode, props),
    },
    nr
  );
  if (!tNode || tNode.children.length > 2) {
    pruneRedundantEmptyLeaves(draft, tPath, nr);
    pruneRedundantEmptyLeaves(
      draft,
      rawChild(rawParent(tPath), (tPath.at(-1) ?? 0) + 1),
      nr
    );
  }
};

export const mergeTextAt = (
  draft: TxDraft,
  parentPath: RawPath,
  rightIdx: number,
  root?: string,
  removeEmptyRight = false,
  raw = false
): number | undefined => {
  if (rightIdx <= 0) return undefined;
  const nr = normalizeRoot(root);
  const parent = getNode(draft, parentPath, nr);
  if (!isElementNode(parent) || rightIdx >= parent.children.length) {
    return undefined;
  }
  const left = parent.children[rightIdx - 1];
  const right = parent.children[rightIdx];
  if (!isTextNode(left) || !isTextNode(right)) return undefined;
  if (!raw || !draft.txHandle.tags.has?.('defer-composition-merge')) {
    const ops = raw ? draft.operations : draft.txHandle;
    if (removeEmptyRight && !right.text.length) {
      ops.removeNodes(parentPath, rightIdx, 1, nr);
    } else if (hasSameLeafMarks(left, right)) {
      ops.joinNodes(rawChild(parentPath, rightIdx), nr);
    }
  }
  return left.text.length;
};

export const isRedundantEmptyLeaf = (
  parent: ElementNode,
  idx: number,
  isInlineChild: (node: Descendant | undefined, index: number) => boolean
): boolean => {
  const child = parent.children[idx];
  if (!isTextNode(child) || child.text.length || parent.children.length <= 1) {
    return false;
  }
  const prev = parent.children[idx - 1];
  const next = parent.children[idx + 1];
  return (
    (!isInlineChild(prev, idx - 1) || isTextNode(next)) &&
    (!isInlineChild(next, idx + 1) || isTextNode(prev))
  );
};

const pruneRedundantEmptyLeaves = (
  draft: TxDraft,
  blockPath: RawPath,
  root?: string
): void => {
  const nr = normalizeRoot(root);
  let block = getNode(draft, blockPath, nr);
  if (!isElementNode(block) || block.children.length <= 1) return;
  for (let i = block.children.length - 1; i >= 0; i -= 1) {
    if (!isElementNode(block) || block.children.length <= 1) break;
    if (isRedundantEmptyLeaf(block, i, (n) => isInline(draft, n))) {
      removeNodes(draft, blockPath, i, 1, nr);
      block = getNode(draft, blockPath, nr);
    }
  }
};
