import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  sameValue,
} from './clone';
import type { Editor } from './editor-types';
import { isString, asObject } from './plugin-utils';
import { countWork } from './ports';
import {
  applyTreePropertyDefaults,
  EditorSchemaValidationError,
} from './schema';
import { explicitRootOf } from './selection-root';
import { normalizeRoot } from './step-validate';
import { applyStep, getNodeAtDoc, mapSelection } from './steps';
import { findInListDir, INVALID_ROOT, isRangeLike } from './tx-delete';
import type { RecordCollectionRef, TxDraft } from './tx-types';
import {
  EMPTY_META,
  STRUCTURAL_KEYS,
  setContentRootsCache,
  resolveCollectionKey,
  copyOwnSafeProps,
  readRootSafe,
  readRecordSafe,
  diffObjectPatch,
  buildSplitBlockProps,
  optRoot,
  parentAndIndex,
  visitRootRefs,
  visitAllRootRefs,
  isUnknownPreserveSchema,
  findLockedUnknownChildRootNode,
} from './tx-utils';
import {
  type Descendant,
  type ElementNode,
  type Path,
  type Point,
  type Step,
  isElementNode,
  isTextNode,
} from './types';
import { pruneRedundantEmptyLeaves } from './verbs/marks';
import { recordViewPlacement } from './view-carets';

const rootSlot = (draft: TxDraft, elType: string, slot: string) => {
  const declared = draft.activeSchema.getElementContentRoots(elType);
  return declared && Object.hasOwn(declared, slot)
    ? asObject(declared[slot])
    : undefined;
};

export const isSharedChildRootSlot = (
  draft: TxDraft,
  elType: string,
  slot: string
) => rootSlot(draft, elType, slot)?.ownership === 'shared';

const isSetChildRootSlot = (draft: TxDraft, elType: string, slot: string) =>
  asObject(rootSlot(draft, elType, slot)?.structure)?.kind === 'set';

const getSetContentRoots = (draft: TxDraft): ReadonlySet<string> => {
  let bySchema = setContentRootsCache.get(draft.curValue);
  const cached = bySchema?.get(draft.activeSchema);
  if (cached) return cached;
  const found = new Set<string>();
  visitAllRootRefs(
    draft.curValue.children,
    draft.curValue.roots,
    (ref, node, slot) => {
      if (ref && isSetChildRootSlot(draft, node.type, slot)) found.add(ref);
    }
  );
  if (!bySchema) {
    bySchema = new WeakMap();
    setContentRootsCache.set(draft.curValue, bySchema);
  }
  bySchema.set(draft.activeSchema, found);
  return found;
};

export const isSetContentRoot = (
  draft: TxDraft,
  rootName: string | undefined
): boolean => {
  if (!rootName || rootName === 'main') return false;
  if (!draft.curValue.roots || !Object.hasOwn(draft.curValue.roots, rootName)) {
    return false;
  }
  return getSetContentRoots(draft).has(rootName);
};

export const collectExclusiveChildRoots = (
  draft: TxDraft,
  nodes: readonly Descendant[],
  out: Set<string>
): void => {
  visitRootRefs(nodes, (ref, node, slot) => {
    if (
      isSafeObjectKey(ref) &&
      !isSharedChildRootSlot(draft, node.type, slot)
    ) {
      out.add(ref);
    }
  });
};

export const gcOrphanedChildRoots = (draft: TxDraft): void => {
  if (
    !draft.removedChildRootCandidates ||
    draft.removedChildRootCandidates.size === 0 ||
    !draft.curValue.roots
  ) {
    return;
  }
  while (draft.removedChildRootCandidates.size > 0 && draft.curValue.roots) {
    const referenced = new Set<string>();
    visitAllRootRefs(
      draft.curValue.children,
      draft.curValue.roots,
      (ref, _node, _slot, owner) => {
        if (ref !== owner) referenced.add(ref);
      }
    );
    const toDelete: string[] = [];
    for (const candidate of [...draft.removedChildRootCandidates]) {
      if (!Object.hasOwn(draft.curValue.roots, candidate)) {
        draft.removedChildRootCandidates.delete(candidate);
        continue;
      }
      if (!referenced.has(candidate)) {
        toDelete.push(candidate);
      }
    }
    if (toDelete.length === 0) break;
    for (const rootName of toDelete) {
      const prevNodes = readRootSafe(draft.curValue.roots, rootName);
      if (prevNodes) {
        collectExclusiveChildRoots(
          draft,
          prevNodes,
          draft.removedChildRootCandidates
        );
      }
      draft.removedChildRootCandidates.delete(rootName);
      deleteRoot(draft, rootName);
    }
  }
};

export const assertOpen = (draft: TxDraft) => {
  if (draft.sealed) {
    throw new Error('Transaction handle cannot be used after commit');
  }
};

export const getNode = (
  draft: TxDraft,
  path: Path,
  root?: string
): Descendant | null => getNodeAtDoc(draft.curValue, path, normalizeRoot(root));

export const getRootChildren = (
  draft: TxDraft,
  root?: string
): readonly Descendant[] => {
  const norm = normalizeRoot(root);
  if (norm === undefined) return draft.curValue.children;
  return isSafeObjectKey(norm) &&
    draft.curValue.roots &&
    Object.hasOwn(draft.curValue.roots, norm)
    ? draft.curValue.roots[norm]
    : [];
};

export const childrenAt = (
  draft: TxDraft,
  path: Path,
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

export const readPointRoot = (draft: TxDraft, pt: Point) => pt.root;

const resolveRangeRoot = (
  draft: TxDraft,
  range: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  },
  rawOptRoot?: string
): string | undefined | typeof INVALID_ROOT => {
  const optVal = normalizeRoot(rawOptRoot);
  const outerVal = normalizeRoot(range.root);
  const fallback = range.root !== undefined ? outerVal : optVal;
  const aRoot = readPointRoot(draft, range.anchor);
  const fRoot = readPointRoot(draft, range.focus);
  const effAnchor = aRoot !== undefined ? normalizeRoot(aRoot) : fallback;
  const effFocus = fRoot !== undefined ? normalizeRoot(fRoot) : fallback;
  return effAnchor !== effFocus ||
    (range.root !== undefined && effAnchor !== outerVal) ||
    (rawOptRoot !== undefined && effAnchor !== optVal)
    ? INVALID_ROOT
    : effAnchor;
};

export const resolveTxTarget = (
  draft: TxDraft,
  rawOptRoot?: string,
  rawAt?: unknown
): string | undefined | typeof INVALID_ROOT => {
  if (isRangeLike(rawAt)) return resolveRangeRoot(draft, rawAt, rawOptRoot);
  const optVal = normalizeRoot(rawOptRoot);
  const requestedRoot = Array.isArray(rawAt)
    ? undefined
    : explicitRootOf(rawAt);
  if (requestedRoot !== undefined) {
    const atRoot = normalizeRoot(requestedRoot);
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
  targetPath: Path,
  isLast: boolean,
  root?: string
): Point | null => {
  const normRoot = normalizeRoot(root);
  const walkList = (list: readonly Descendant[], pre: Path): Point | null =>
    findInListDir(list, isLast, (node, i) => walkNode(node, [...pre, i]));
  const walkNode = (node: Descendant, path: Path): Point | null =>
    isTextNode(node)
      ? { offset: isLast ? node.text.length : 0, path, ...optRoot(normRoot) }
      : walkList(node.children, path);
  if (targetPath.length === 0) {
    return walkList(getRootChildren(draft, normRoot), []);
  }
  const target = getNode(draft, targetPath, normRoot);
  return target ? walkNode(target, targetPath) : null;
};

export const stampElementIds = (
  draft: TxDraft,
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.map((node) => {
    // A detached node retains its key when moved to another root in this transaction.
    const tracker = draft.params.onReplaceNode;
    if (
      typeof tracker === 'object' &&
      tracker.hasNodeKey(node) &&
      !tracker.isLiveNode(node)
    ) {
      return node;
    }
    if (!isElementNode(node)) return cloneValue(node);
    const cloned = cloneValue(node) as ElementNode & Record<string, unknown>;
    const withChildren: ElementNode = {
      ...cloned,
      children: stampElementIds(draft, cloned.children),
    };
    return draft.activeSchema.applyNodePropertyDefaults
      ? draft.activeSchema.applyNodePropertyDefaults(withChildren)
      : withChildren;
  });

export const pushStep = (draft: TxDraft, step: Step) => {
  assertOpen(draft);
  if (step.kind === 'recordOp') {
    draft.activeSchema.validateRecord?.(step.collection, step.next);
  }
  let effectiveStep = step;
  if (draft.activeSchema.hasPropertyDefaults) {
    if (step.kind === 'spliceChildren' && step.insert.length > 0) {
      const defaulted = applyTreePropertyDefaults(
        step.insert,
        draft.activeSchema
      );
      if (defaulted !== step.insert) {
        effectiveStep = { ...step, insert: defaulted };
      }
    } else if (
      step.kind === 'rootOp' &&
      step.op === 'create' &&
      step.next &&
      step.next.length > 0
    ) {
      const defaulted = applyTreePropertyDefaults(
        step.next,
        draft.activeSchema
      );
      if (defaulted !== step.next) {
        effectiveStep = { ...step, next: defaulted };
      }
    }
  }
  if (draft.params.ids && !draft.replacing) {
    effectiveStep = draft.params.ids.prepare(draft.curValue, effectiveStep);
  }
  if (effectiveStep.kind === 'setSelection') {
    draft.curSel = effectiveStep.next;
    if (draft.curSel && draft.params.editor) {
      recordViewPlacement(draft.params.editor as Editor, draft.curSel);
    }
  } else {
    draft.curValue = applyStep(
      draft.curValue,
      effectiveStep,
      draft.params.onReplaceNode
    );
    draft.curSel = mapSelection(draft.curSel, effectiveStep);
  }
  draft.recordedSteps.push(effectiveStep);
  countWork('tx.step');
};

export const pushRootStep = (
  draft: TxDraft,
  step: Record<string, unknown>,
  normRoot?: string
) => {
  pushStep(
    draft,
    (normRoot !== undefined ? { ...step, root: normRoot } : step) as Step
  );
};

export const getRecordCollection = (
  draft: TxDraft,
  collection: RecordCollectionRef
) => {
  const key = resolveCollectionKey(collection);
  return draft.curValue.records && Object.hasOwn(draft.curValue.records, key)
    ? draft.curValue.records[key]
    : undefined;
};

export const canInsertNodesAt = (
  draft: TxDraft,
  path: Path,
  nodes: readonly Descendant[],
  root?: string
): boolean => {
  const normRoot = normalizeRoot(root);
  const parent = path.length ? getNode(draft, path, normRoot) : null;
  if (path.length ? !isElementNode(parent) : normRoot !== undefined) {
    return true;
  }
  const type = isElementNode(parent) ? parent.type : 'root';
  for (const n of nodes) {
    if (
      !isElementNode(n) ||
      draft.activeSchema.allowsElementType(type, n.type)
    ) {
      continue;
    }
    if (!path.length && draft.activeSchema.hasNamedRoots) {
      throw new TypeError(
        `Element ${n.type} is not allowed in the document root.`
      );
    }
    if (normRoot && n.childRoots) {
      throw new EditorSchemaValidationError(
        `Element "${type}" cannot contain "${n.type}".`
      );
    }
    return false;
  }
  return true;
};

export const insertNodes = (
  draft: TxDraft,
  path: Path,
  index: number,
  nodes: readonly Descendant[],
  root?: string
) => {
  if (nodes.length === 0) return;
  const normRoot = normalizeRoot(root);
  if (!canInsertNodesAt(draft, path, nodes, normRoot)) return;
  pushRootStep(
    draft,
    {
      index,
      insert: stampElementIds(draft, nodes),
      kind: 'spliceChildren',
      path,
      removed: [],
    },
    normRoot
  );
};

export const removeNodes = (
  draft: TxDraft,
  path: Path,
  index: number,
  count: number,
  root?: string
) => {
  if (count <= 0) return;
  const normRoot = normalizeRoot(root);
  let removed: Descendant[];
  if (path.length === 0 && normRoot === undefined) {
    const chunks = getDocMainChunks(draft.curValue);
    const end = Math.min(chunks.length, index + count);
    removed = [];
    for (let i = Math.max(0, index); i < end; i += 1) {
      const item = chunkedGet(chunks, i);
      if (item) removed.push(item);
    }
  } else {
    const parentChildren =
      path.length === 0 && normRoot !== undefined
        ? readRootSafe(draft.curValue.roots, normRoot)
        : (getNode(draft, path, normRoot) as ElementNode | null)?.children;
    if (!parentChildren) return;
    removed = parentChildren.slice(index, index + count);
  }
  if (removed.length === 0) return;
  if (isUnknownPreserveSchema(draft.activeSchema)) {
    const locked = findLockedUnknownChildRootNode(removed, draft.activeSchema);
    if (locked) {
      throw new Error(`Cannot delete preserved unknown "${locked.type}"`);
    }
  }
  // Preserve live node refs inside removed so invertStep + applyStep restores NodeKeys on undo.
  pushRootStep(
    draft,
    { index, insert: [], kind: 'spliceChildren', path, removed },
    normRoot
  );
  if (draft.curValue.roots) {
    collectExclusiveChildRoots(
      draft,
      removed,
      (draft.removedChildRootCandidates ??= new Set<string>())
    );
  }
};

export const setNodeProps = (
  draft: TxDraft,
  path: Path,
  props: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const normRoot = normalizeRoot(root);
  const node = getNode(draft, path, normRoot);
  if (!node) return;
  if (
    isElementNode(node) &&
    isString(props.type) &&
    props.type.length > 0 &&
    props.type !== node.type
  ) {
    if (path.length === 1 && normRoot === undefined) {
      if (!draft.activeSchema.allowsElementType('root', props.type)) return;
    } else if (path.length > 1) {
      const parentNode = getNode(draft, path.slice(0, -1), normRoot);
      if (
        parentNode &&
        isElementNode(parentNode) &&
        !draft.activeSchema.allowsElementType(parentNode.type, props.type)
      ) {
        return;
      }
    }
  }
  let effectiveProps = props;
  if (
    isElementNode(node) &&
    isString(props.type) &&
    props.type.length > 0 &&
    props.type !== node.type &&
    draft.activeSchema.hasPropertyDefaults &&
    draft.activeSchema.applyNodePropertyDefaults
  ) {
    const candidate = { ...node, ...props } as ElementNode;
    const defaulted = draft.activeSchema.applyNodePropertyDefaults(candidate);
    if (defaulted !== candidate) {
      const mergedProps: Record<string, unknown> = { ...props };
      const defRec = defaulted as Readonly<Record<string, unknown>>;
      for (const k of Object.keys(defRec)) {
        if (
          k !== 'children' &&
          k !== 'type' &&
          !Object.hasOwn(mergedProps, k) &&
          !Object.hasOwn(node, k)
        ) {
          mergedProps[k] = defRec[k];
        }
      }
      effectiveProps = mergedProps;
    }
  }
  const diff = diffObjectPatch(
    node,
    effectiveProps,
    'node prop key',
    (k, v) =>
      k !== 'children' &&
      k !== 'text' &&
      (k !== 'type' || (isElementNode(node) && isString(v) && v.length > 0))
  );
  if (!diff.hasChanges) return;
  // Validate the final draft at admission. Only a lossy clone can hide a
  // malformed property, such as a nested key stripped from an action payload.
  if (
    draft.activeSchema.hasPropertyValidators &&
    isElementNode(node) &&
    Object.keys(diff.next).some(
      (key) => !sameValue(effectiveProps[key], diff.next[key])
    )
  ) {
    draft.activeSchema.validateNodeProps?.(
      { ...node, ...effectiveProps },
      (key) => {
        if (
          Object.hasOwn(diff.next, key) &&
          !sameValue(effectiveProps[key], diff.next[key])
        ) {
          throw new EditorSchemaValidationError(
            `Editor element property "${key}" fails custom property validation.`
          );
        }
      }
    );
  }
  pushRootStep(
    draft,
    { kind: 'setProps', next: diff.next, path, prev: diff.prev },
    normRoot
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
    next: stampElementIds(draft, children),
    op: 'create',
    ...(prev !== undefined ? { prev: cloneValue(prev) } : {}),
    root: name,
  });
};

export const deleteRecord = (
  draft: TxDraft,
  collection: string,
  id: string
) => {
  const prev = readRecordSafe(draft.curValue.records, collection, id);
  if (prev === undefined) return;
  pushStep(draft, {
    collection,
    id,
    kind: 'recordOp',
    next: undefined,
    prev: cloneValue(prev),
  });
};

export const deleteRoot = (draft: TxDraft, name: string) => {
  const prev = readRootSafe(draft.curValue.roots, name);
  if (prev === undefined) return;
  pushStep(draft, { kind: 'rootOp', op: 'delete', prev, root: name });
};

export const getValue = (draft: TxDraft) =>
  draft.params.projectForRead
    ? draft.params.projectForRead(draft.curValue)
    : draft.curValue;

export const setLeafMarks = (
  draft: TxDraft,
  path: Path,
  marks: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const normRoot = normalizeRoot(root);
  const leaf = getNode(draft, path, normRoot);
  if (!isTextNode(leaf)) return;
  const diff = diffObjectPatch(
    leaf,
    marks,
    'mark key',
    (k) => !STRUCTURAL_KEYS.has(k)
  );
  if (!diff.hasChanges) return;
  pushRootStep(
    draft,
    { kind: 'setLeafMarks', next: diff.next, path, prev: diff.prev },
    normRoot
  );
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
    next: value === undefined ? undefined : cloneValue(value),
    prev: prev === undefined ? undefined : cloneValue(prev),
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
  path: Path,
  position: number,
  root?: string
) => {
  const normRoot = normalizeRoot(root);
  const node = getNode(draft, path, normRoot);
  if (!isTextNode(node)) return;
  pushRootStep(
    draft,
    {
      kind: 'splitNode',
      path,
      position,
      props: copyOwnSafeProps(node, 'text'),
    },
    normRoot
  );
};

export const moveNode = (
  draft: TxDraft,
  from: Path,
  to: Path,
  fromRoot?: string,
  toRoot?: string
) => {
  const normFrom = normalizeRoot(fromRoot);
  const normTo = normalizeRoot(toRoot);
  pushStep(draft, {
    from,
    ...(normFrom !== undefined ? { fromRoot: normFrom } : {}),
    kind: 'moveNode',
    to,
    ...(normTo !== undefined ? { toRoot: normTo } : {}),
  });
};

export const splitNode = (
  draft: TxDraft,
  path: Path,
  position: number,
  props?: Readonly<Record<string, unknown>>,
  root?: string
) => {
  const normRoot = normalizeRoot(root);
  const node = getNode(draft, path, normRoot);
  if (!node) return;
  let targetPath = path;
  let targetPos = position;
  let targetNode: ElementNode | null = isElementNode(node) ? node : null;
  if (isTextNode(node)) {
    splitLeaf(draft, path, position, normRoot);
    if (path.length < 2) return;
    const [blockPath, idx] = parentAndIndex(path);
    const blockNode = getNode(draft, blockPath, normRoot);
    targetPath = blockPath;
    targetPos = idx + 1;
    targetNode = isElementNode(blockNode) ? blockNode : null;
  }
  pushRootStep(
    draft,
    {
      kind: 'splitNode',
      path: targetPath,
      position: targetPos,
      props: buildSplitBlockProps(targetNode, props),
    },
    normRoot
  );
  const rightPath: Path = [
    ...targetPath.slice(0, -1),
    (targetPath.at(-1) ?? 0) + 1,
  ];
  if (!targetNode || targetNode.children.length > 2) {
    pruneRedundantEmptyLeaves(draft, targetPath, normRoot);
    pruneRedundantEmptyLeaves(draft, rightPath, normRoot);
  }
};
