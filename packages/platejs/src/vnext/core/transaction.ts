import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathIsAncestor,
  pathStartsWith,
  sameValue,
} from './clone';
import type { PluginHandleAccess } from './plugins';
import { countWork } from './ports';
import { compileSchema, type CompiledSchema } from './schema';
import { normalizeRoot } from './step-validate';
import {
  applyStep,
  getNodeAtDoc,
  mapSelection,
  type StepNodeObserver,
} from './steps';
import {
  createTxDeleteHelpers,
  findInListDir,
  hasSameLeafMarks,
  INVALID_ROOT,
  isPointLike,
  isRangeExpanded,
  isRangeLike,
  orderRangePoints,
} from './tx-delete';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
  Selection,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';

const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const DEFAULT_TX_SCHEMA: CompiledSchema = compileSchema([]);
const STRUCTURAL_KEYS = new Set(['children', 'text', 'type']);
let splitPersistedIdCounter = 0;

function allocateSplitId(prevId: string): string {
  splitPersistedIdCounter += 1;
  const nonce =
    globalThis.crypto?.randomUUID?.().slice(0, 8) ??
    `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return `${prevId}_s${nonce}_${splitPersistedIdCounter}`;
}

function normalizeSelectionInput(
  selection: Selection | null
): Selection | null {
  if (!selection) return null;
  const cloned = cloneValue(selection) as unknown as Record<string, unknown>;
  if (
    typeof cloned.kind !== 'string' &&
    cloned.anchor &&
    cloned.focus &&
    (cloned.type === undefined || cloned.type === 'text')
  ) {
    delete cloned.type;
    cloned.kind = 'text';
  }
  if (cloned.root === 'main') {
    delete cloned.root;
  }
  return cloned as unknown as Selection;
}

type ResolveTxHandle<T> = T extends { readonly base: infer B } ? B : T;

type ExtractTxPluginAccess<THandle> =
  ResolveTxHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<any, infer TCommands, infer TApi, any>;
  }
    ? ([TCommands[keyof TCommands]] extends [never]
        ? any
        : TCommands & { readonly [command: string]: (...args: any[]) => any }) &
        ([TApi[keyof TApi]] extends [never]
          ? any
          : TApi & { readonly [method: string]: (...args: any[]) => any })
    : any;

type ExtractTxPluginNode<T> =
  ResolveTxHandle<T> extends { readonly __nodeType?: infer N }
    ? N extends Descendant
      ? N
      : Descendant
    : Descendant;

type RecordCollectionRef =
  | string
  | { readonly key?: string; readonly name?: string };

function resolveCollectionKey(collection: RecordCollectionRef): string {
  return typeof collection === 'string'
    ? collection
    : String(collection?.key ?? collection?.name ?? '');
}

type NodeLocation =
  | Descendant
  | import('./types').NodeKey
  | Path
  | Point
  | Selection
  | string
  | null
  | undefined;

type TxPathOpts = { readonly at?: Path; readonly root?: string };

interface TxNodeQueryOptions<TNode extends Descendant = Descendant> {
  readonly at?: NodeLocation;
  readonly match?: (node: TNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string;
  readonly [key: string]: unknown;
}

interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: TxNodeQueryOptions): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => Array<readonly [ElementNode, Path]>;
  readonly byId: (
    id: string,
    root?: string
  ) =>
    | {
        readonly key: import('./types').NodeKey;
        readonly node: ElementNode;
        readonly path: Path;
        readonly root?: string;
      }
    | undefined;
  readonly entries: {
    <T extends Descendant>(
      options: TxNodeQueryOptions & {
        readonly match: (node: Descendant, path: Path) => node is T;
      }
    ): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: TxNodeQueryOptions): IterableIterator<readonly [any, Path]>;
  };
  readonly get: {
    <P extends { readonly key: string }>(
      at: NodeLocation,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?: NodeLocation,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly move: (...args: any[]) => any;
  readonly remove: (...args: any[]) => any;
  readonly replace: (...args: any[]) => any;
  readonly replaceChildren: (...args: any[]) => any;
  readonly set: (...args: any[]) => any;
  readonly some: (options?: TxNodeQueryOptions) => boolean;
  readonly split: (...args: any[]) => any;
  readonly toArray: (
    options?: Record<string, unknown>
  ) => Array<readonly [Descendant, Path]>;
  readonly unset: (...args: any[]) => any;
  readonly unwrap: (...args: any[]) => any;
  readonly wrap: (...args: any[]) => any;
}

/** Mutable step-recording handle passed to editor.tx callbacks. */
export interface Transaction {
  readonly anchor: any;
  readonly authored: any;
  readonly blocks: any;
  readonly break: any;
  readonly children: (root?: string) => readonly Descendant[];
  readonly command: any;
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly dom: any;
  readonly getField: <T>(field: { readonly initial: () => T }) => T;
  readonly getValue: () => DocumentValue;
  readonly history: any;
  readonly insertNode: (path: Path, node: Descendant, root?: string) => void;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => void;
  readonly insertText: (
    path: Path,
    offset: number,
    text: string,
    root?: string
  ) => void;
  readonly joinNodes: (path: Path, root?: string) => void;
  readonly key: (...args: any[]) => any;
  readonly marks: any;
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly nodes: TxNodesHelper;
  readonly plugin: <THandle extends { readonly key: string }>(
    handle: THandle
  ) => ExtractTxPluginAccess<THandle>;
  readonly plugins: any;
  readonly points: any;
  readonly pushStep: (step: Step) => void;
  readonly ranges: any;
  readonly records: {
    readonly delete: (collection: RecordCollectionRef, id: string) => void;
    readonly drop: (collection: RecordCollectionRef, id: string) => void;
    readonly entries: (
      collection: RecordCollectionRef
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: RecordCollectionRef, id?: string) => any;
    readonly has: (collection: RecordCollectionRef, id: string) => boolean;
    readonly patch: (
      collection: RecordCollectionRef,
      id: string,
      patch?: Record<string, unknown>
    ) => void;
    readonly put: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
    readonly set: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
  };
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly roots: {
    readonly create: (root: string, value: any) => any;
    readonly delete: (root: string) => any;
    readonly replace: (root: string, value: any) => any;
  };
  readonly schema: import('./schema').CompiledSchema;
  readonly selection: (() =>
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null) & {
    readonly collapse: (...args: any[]) => any;
    readonly move: (...args: any[]) => any;
    readonly select: (...args: any[]) => any;
    readonly set: (...args: any[]) => any;
  };
  readonly setField: <T>(
    field: { readonly initial: () => T },
    value: T
  ) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setMeta: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: Selection | null) => void;
  readonly setStoredMarks: (
    marks: Readonly<Record<string, unknown>> | null
  ) => void;
  readonly slice: {
    readonly replace: (slice: any, options?: Record<string, unknown>) => any;
  };
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
  readonly table: any;
  readonly tags: {
    readonly add: (tag: string) => void;
    readonly has?: (tag: string) => boolean;
  };
  readonly text: any;
  readonly unique: any;
  readonly value: (() => DocumentValue) & {
    readonly get: () => DocumentValue;
    readonly replace: (
      nextChildren: DocumentValue | readonly Descendant[]
    ) => void;
  };
  readonly view: any;
}

function copyOwnSafeProps(
  source: object,
  excludeKey: string
): Record<string, unknown> {
  const rec = source as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(rec)) {
    if (k !== excludeKey && isSafeObjectKey(k)) {
      out[k] = cloneValue(rec[k]);
    }
  }
  return out;
}

function readRootSafe(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  name: string
): readonly Descendant[] | undefined {
  assertSafeObjectKey(name, 'root name');
  return roots && Object.hasOwn(roots, name) ? roots[name] : undefined;
}

function readRecordSafe(
  records:
    | Readonly<Record<string, Readonly<Record<string, unknown>>>>
    | undefined,
  collection: string,
  id: string
): unknown {
  assertSafeObjectKey(collection, 'record collection');
  assertSafeObjectKey(id, 'record id');
  if (!records || !Object.hasOwn(records, collection)) return undefined;
  const col = records[collection];
  return col && Object.hasOwn(col, id) ? col[id] : undefined;
}

function diffObjectPatch(
  current: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
  keyLabel: string,
  allowKey?: (key: string, value: unknown) => boolean
): {
  readonly hasChanges: boolean;
  readonly next: Record<string, unknown>;
  readonly prev: Record<string, unknown>;
} {
  const prev: Record<string, unknown> = {};
  const next: Record<string, unknown> = {};
  let hasChanges = false;
  for (const k of Object.keys(patch)) {
    if (allowKey && !allowKey(k, patch[k])) continue;
    assertSafeObjectKey(k, keyLabel);
    prev[k] = Object.hasOwn(current, k) ? cloneValue(current[k]) : undefined;
    next[k] = patch[k] === undefined ? undefined : cloneValue(patch[k]);
    hasChanges = true;
  }
  return { hasChanges, next, prev };
}

function buildSplitBlockProps(
  node: ElementNode | null,
  props?: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const blockProps = node ? copyOwnSafeProps(node, 'children') : {};
  if (
    typeof blockProps.id === 'string' &&
    (!props || !Object.hasOwn(props, 'id'))
  ) {
    blockProps.id = allocateSplitId(blockProps.id);
  }
  if (props) Object.assign(blockProps, cloneValue(props));
  return blockProps;
}

const optRoot = (root?: string): { readonly root?: string } =>
  root !== undefined ? { root } : {};

const parentAndIndex = (path: Path): readonly [Path, number] => [
  path.slice(0, -1),
  path.at(-1) ?? 0,
];

function diffRecordMaps<V>(
  prev: Readonly<Record<string, V>> | undefined,
  next: Readonly<Record<string, V>> | undefined,
  onDelete: (key: string) => void,
  onSet: (key: string, value: V) => void
): void {
  const p = prev ?? {};
  const n = next ?? {};
  for (const k of Object.keys(p)) {
    if (!Object.hasOwn(n, k)) onDelete(k);
  }
  for (const k of Object.keys(n)) {
    if (!Object.hasOwn(p, k) || !sameValue(p[k], n[k])) onSet(k, n[k]);
  }
}

export interface TransactionRunnerState {
  readonly applyStagedFields: () => void;
  readonly getCurSel: () => Selection | null;
  readonly getCurStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getCurValue: () => DocumentValue;
  readonly getHistoryFlags: () => {
    readonly merge?: boolean;
    readonly save?: boolean;
  };
  readonly getSteps: () => readonly Step[];
  readonly getTags: () => readonly string[];
  readonly hasFieldChanges: () => boolean;
  readonly seal: () => void;
  readonly txHandle: Transaction;
}

export function createTransactionHandle(params: {
  readonly beforeSel: Selection | null;
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly getNodeKey?: (node: object) => import('./types').NodeKey;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
  readonly resolvePlugin?: (handle: { readonly key: string }) => unknown;
  readonly schema?: CompiledSchema;
  readonly stateFields?: Map<object, unknown>;
}): TransactionRunnerState {
  let curValue = params.beforeValue;
  let curSel = params.beforeSel;
  let curStoredMarks = params.beforeStoredMarks;
  const recordedSteps: Step[] = [];
  const stagedFields = new Map<object, unknown>();
  const txTags = new Set<string>();
  let saveFlag: boolean | undefined;
  let mergeFlag: boolean | undefined;
  let sealed = false;
  const activeSchema = params.schema ?? DEFAULT_TX_SCHEMA;

  const assertOpen = () => {
    if (sealed) {
      throw new Error('Transaction handle cannot be used after commit');
    }
  };

  const getNode = (path: Path, root?: string): Descendant | null =>
    getNodeAtDoc(curValue, path, normalizeRoot(root));

  const getRootChildren = (root?: string): readonly Descendant[] => {
    const norm = normalizeRoot(root);
    if (norm === undefined) return curValue.children;
    return isSafeObjectKey(norm) &&
      curValue.roots &&
      Object.hasOwn(curValue.roots, norm)
      ? curValue.roots[norm]
      : [];
  };

  const readPointRoot = (pt: Point): string | undefined => pt.root;

  const resolveRangeRoot = (
    range: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    },
    rawOptRoot?: string
  ): string | undefined | typeof INVALID_ROOT => {
    const hasOpt = rawOptRoot !== undefined;
    const optRootVal = normalizeRoot(rawOptRoot);
    const hasOuter = range.root !== undefined;
    const outerRoot = normalizeRoot(range.root);
    const fallback = hasOuter ? outerRoot : hasOpt ? optRootVal : undefined;
    const anchorRoot = readPointRoot(range.anchor);
    const focusRoot = readPointRoot(range.focus);
    const effAnchor =
      anchorRoot !== undefined ? normalizeRoot(anchorRoot) : fallback;
    const effFocus =
      focusRoot !== undefined ? normalizeRoot(focusRoot) : fallback;
    if (
      effAnchor !== effFocus ||
      (hasOuter && effAnchor !== outerRoot) ||
      (hasOpt && effAnchor !== optRootVal)
    ) {
      return INVALID_ROOT;
    }
    return effAnchor;
  };

  const resolveTxTarget = (
    rawOptRoot?: string,
    rawAt?: unknown
  ): string | undefined | typeof INVALID_ROOT => {
    const hasOpt = rawOptRoot !== undefined;
    const optRootVal = normalizeRoot(rawOptRoot);
    if (isRangeLike(rawAt)) return resolveRangeRoot(rawAt, rawOptRoot);
    if (
      rawAt &&
      typeof rawAt === 'object' &&
      !Array.isArray(rawAt) &&
      'root' in rawAt &&
      typeof (rawAt as { readonly root?: unknown }).root === 'string'
    ) {
      const atRoot = normalizeRoot((rawAt as { readonly root: string }).root);
      return hasOpt && optRootVal !== atRoot ? INVALID_ROOT : atRoot;
    }
    if (hasOpt) return optRootVal;
    return rawAt === undefined && curSel?.kind === 'text'
      ? normalizeRoot(curSel.root)
      : undefined;
  };

  const matchingTextSelection = (
    rawOptRoot: string | undefined,
    targetRoot: string | undefined
  ) =>
    curSel?.kind === 'text' &&
    (rawOptRoot === undefined || targetRoot === normalizeRoot(curSel.root))
      ? curSel
      : null;

  const findEdgeInList = (
    list: readonly Descendant[],
    prefix: Path,
    isLast: boolean,
    normRoot?: string
  ): Point | null =>
    findInListDir(list, isLast, (node, i) =>
      findEdgeTextPointInNode(node, [...prefix, i], isLast, normRoot)
    );

  const findEdgeTextPointInNode = (
    node: Descendant,
    path: Path,
    isLast: boolean,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    if (isTextNode(node)) {
      return {
        offset: isLast ? node.text.length : 0,
        path,
        ...(normRoot ? { root: normRoot } : {}),
      };
    }
    return findEdgeInList(node.children, path, isLast, normRoot);
  };

  const findEdgeTextPoint = (
    targetPath: Path,
    isLast: boolean,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    if (targetPath.length === 0) {
      return findEdgeInList(getRootChildren(normRoot), [], isLast, normRoot);
    }
    const target = getNode(targetPath, normRoot);
    return target
      ? findEdgeTextPointInNode(target, targetPath, isLast, normRoot)
      : null;
  };

  const pushStep = (step: Step) => {
    assertOpen();
    if (step.kind === 'setSelection') {
      curSel = step.next;
    } else {
      curValue = applyStep(curValue, step, params.onReplaceNode);
      curSel = mapSelection(curSel, step);
    }
    recordedSteps.push(step);
    countWork('tx.step');
  };

  const pushRootStep = (step: Record<string, unknown>, normRoot?: string) => {
    pushStep(
      (normRoot !== undefined ? { ...step, root: normRoot } : step) as Step
    );
  };

  const setSelection = (selection: Selection | null) => {
    assertOpen();
    const prev = curSel;
    const next = normalizeSelectionInput(selection);
    curStoredMarks = null;
    pushStep({ kind: 'setSelection', next, prev });
  };

  const setCollapsedSelection = (pt: Point, root?: string): void => {
    setSelection({ anchor: pt, focus: pt, kind: 'text', ...optRoot(root) });
  };

  const resolveActiveTextPoint = (
    at?: Path | Point | Selection | null,
    root?: string,
    hasExplicitRoot = false
  ): {
    readonly offset: number;
    readonly path: Path;
    readonly root?: string;
  } | null => {
    const normRoot = normalizeRoot(root);
    if (isRangeLike(at)) {
      const resolved = resolveRangeRoot(
        at,
        hasExplicitRoot ? (normRoot ?? 'main') : undefined
      );
      return resolved !== INVALID_ROOT
        ? {
            offset: at.anchor.offset,
            path: at.anchor.path,
            root: resolved,
          }
        : null;
    }
    if (isPointLike(at)) {
      if (
        hasExplicitRoot &&
        at.root !== undefined &&
        normRoot !== normalizeRoot(at.root)
      ) {
        return null;
      }
      return {
        offset: at.offset,
        path: at.path,
        root: hasExplicitRoot ? normRoot : normalizeRoot(at.root),
      };
    }
    if (Array.isArray(at)) {
      const pt = findEdgeTextPoint(at, true, normRoot);
      if (pt) return { offset: pt.offset, path: pt.path, root: normRoot };
    }
    const sel = matchingTextSelection(
      hasExplicitRoot ? (normRoot ?? 'main') : undefined,
      normRoot
    );
    if (sel) {
      const [start] = orderRangePoints(sel.anchor, sel.focus);
      return {
        offset: start.offset,
        path: start.path,
        root: hasExplicitRoot ? normRoot : normalizeRoot(sel.root),
      };
    }
    const lastPt = findEdgeTextPoint([], true, normRoot);
    return lastPt
      ? { offset: lastPt.offset, path: lastPt.path, root: normRoot }
      : null;
  };

  const resolveWrapTarget = (opts?: {
    readonly at?: Path;
    readonly root?: string;
  }) => {
    const targetRoot = resolveTxTarget(opts?.root, opts?.at);
    if (targetRoot === INVALID_ROOT) return null;
    const at =
      opts?.at ??
      matchingTextSelection(opts?.root, targetRoot)?.anchor.path.slice(0, 1);
    if (!at || at.length === 0) return null;
    const target = getNode(at, targetRoot);
    return target ? { at, target, targetRoot } : null;
  };

  const remapTextSelectionIfCleared = (
    prevSel: Selection | null,
    targetRoot: string | undefined,
    matches: (path: Path) => boolean,
    remapPath: (path: Path) => Path
  ): void => {
    if (
      curSel !== null ||
      prevSel?.kind !== 'text' ||
      normalizeRoot(prevSel.root) !== targetRoot ||
      !matches(prevSel.anchor.path) ||
      !matches(prevSel.focus.path)
    ) {
      return;
    }
    setSelection({
      anchor: {
        offset: prevSel.anchor.offset,
        path: remapPath(prevSel.anchor.path),
      },
      focus: {
        offset: prevSel.focus.offset,
        path: remapPath(prevSel.focus.path),
      },
      kind: 'text',
      ...optRoot(targetRoot),
    });
  };

  const getRecordCollection = (collection: RecordCollectionRef) => {
    const key = resolveCollectionKey(collection);
    return curValue.records && Object.hasOwn(curValue.records, key)
      ? curValue.records[key]
      : undefined;
  };

  const findNodePath = (
    target: Path | Descendant | undefined,
    root: string | undefined,
    emptyDefault = false
  ): Path | null => {
    if (target === undefined) return emptyDefault ? [] : null;
    if (Array.isArray(target)) return target;
    for (const [n, p] of entries({ root })) {
      if (n === target) return p;
    }
    return null;
  };

  const insertNodes = (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => {
    if (nodes.length === 0) return;
    pushRootStep(
      {
        index,
        insert: cloneValue(nodes),
        kind: 'spliceChildren',
        path,
        removed: [],
      },
      normalizeRoot(root)
    );
  };

  const removeNodes = (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => {
    if (count <= 0) return;
    const normRoot = normalizeRoot(root);
    let removed: Descendant[];
    if (path.length === 0 && normRoot === undefined) {
      const chunks = getDocMainChunks(curValue);
      const end = Math.min(chunks.length, index + count);
      removed = [];
      for (let i = Math.max(0, index); i < end; i += 1) {
        const item = chunkedGet(chunks, i);
        if (item) removed.push(item);
      }
    } else {
      const parentChildren =
        path.length === 0 && normRoot !== undefined
          ? readRootSafe(curValue.roots, normRoot)
          : (getNode(path, normRoot) as ElementNode | null)?.children;
      if (!parentChildren) return;
      removed = parentChildren.slice(index, index + count);
    }
    if (removed.length === 0) return;
    // Preserve live node refs inside removed so invertStep + applyStep restores NodeKeys on undo.
    pushRootStep(
      { index, insert: [], kind: 'spliceChildren', path, removed },
      normRoot
    );
  };

  const setNodeProps = (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!node) return;
    const diff = diffObjectPatch(
      node,
      props,
      'node prop key',
      (k, v) =>
        k !== 'children' &&
        k !== 'text' &&
        (k !== 'type' ||
          (isElementNode(node) && typeof v === 'string' && v.length > 0))
    );
    if (!diff.hasChanges) return;
    pushRootStep(
      { kind: 'setProps', next: diff.next, path, prev: diff.prev },
      normRoot
    );
  };

  const setMeta = (patch: Readonly<Record<string, unknown>>) => {
    const diff = diffObjectPatch(
      curValue.meta ?? EMPTY_META,
      patch,
      'meta key'
    );
    if (diff.hasChanges) {
      pushStep({ kind: 'setMeta', next: diff.next, prev: diff.prev });
    }
  };

  const entries = function* entries(opts?: TxNodeQueryOptions) {
    const match = opts?.match;
    function* walk(
      nodes: readonly Descendant[],
      prefix: Path
    ): IterableIterator<readonly [Descendant, Path]> {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const p = [...prefix, i];
        if (!match || match(n, p)) yield [n, p] as const;
        if (isElementNode(n)) yield* walk(n.children, p);
      }
    }
    yield* walk(getRootChildren(opts?.root), []);
  } as TxNodesHelper['entries'];

  const blocks = (opts?: TxNodeQueryOptions<ElementNode>) => {
    const match = opts?.match;
    const out: Array<readonly [ElementNode, Path]> = [];
    for (const [n, p] of entries({ root: opts?.root })) {
      if (isElementNode(n) && (!match || match(n, p))) {
        out.push([n, p] as const);
      }
    }
    return out;
  };

  const replaceWrapNode = (
    opts: TxPathOpts | undefined,
    buildNext: (target: Descendant, at: Path) => readonly Descendant[] | null,
    matchSel: (at: Path, p: Path) => boolean,
    remapSel: (at: Path, parentPath: Path, idx: number, p: Path) => Path
  ) => {
    const hit = resolveWrapTarget(opts);
    if (!hit) return;
    const { at, target, targetRoot } = hit;
    const replacement = buildNext(target, at);
    if (replacement === null) return;
    const prevSel = curSel;
    const [parentPath, idx] = parentAndIndex(at);
    removeNodes(parentPath, idx, 1, targetRoot);
    if (replacement.length > 0) {
      insertNodes(parentPath, idx, replacement, targetRoot);
    }
    remapTextSelectionIfCleared(
      prevSel,
      targetRoot,
      (p) => matchSel(at, p),
      (p) => remapSel(at, parentPath, idx, p)
    );
  };

  const insertTextAtSelection = (
    text: string,
    opts?: {
      readonly at?: Path | Point | Selection | null;
      readonly root?: string;
    }
  ): void => {
    if (text.length === 0) return;
    const rawOptRoot = opts?.root;
    const hasOptRoot = rawOptRoot !== undefined;
    const targetRoot = resolveTxTarget(rawOptRoot, opts?.at);
    if (targetRoot === INVALID_ROOT) return;
    const sel = matchingTextSelection(rawOptRoot, targetRoot);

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
      collapsedAfterDelete = txDelete.deleteExpandedTextRange(
        rangeToDelete.anchor,
        rangeToDelete.focus,
        targetRoot
      );
      if (!collapsedAfterDelete) return;
    }

    const pt = collapsedAfterDelete
      ? {
          offset: collapsedAfterDelete.offset,
          path: collapsedAfterDelete.path,
          root: targetRoot,
        }
      : resolveActiveTextPoint(
          opts?.at,
          targetRoot,
          hasOptRoot || opts?.at !== undefined
        );
    if (pt) {
      if (txDelete.hasVoidAncestor(pt.path, pt.root)) return;
      const leaf = getNode(pt.path, pt.root);
      if (!leaf || !isTextNode(leaf)) return;
      const safeOffset = Math.max(0, Math.min(pt.offset, leaf.text.length));
      pushRootStep(
        {
          insert: text,
          kind: 'spliceText',
          offset: safeOffset,
          path: pt.path,
          removed: '',
        },
        pt.root
      );
      if (!opts?.at && sel) {
        setCollapsedSelection(
          { offset: safeOffset + text.length, path: pt.path },
          pt.root
        );
      }
    } else {
      insertNodes(
        [],
        0,
        [{ children: [{ text }], type: 'paragraph' }],
        targetRoot
      );
    }
  };

  const createRoot = (
    name: string,
    children: readonly Descendant[] = [
      { children: [{ text: '' }], type: 'paragraph' },
    ]
  ) => {
    assertSafeObjectKey(name, 'root name');
    const prev = readRootSafe(curValue.roots, name);
    pushStep({
      kind: 'rootOp',
      next: cloneValue(children),
      op: 'create',
      ...(prev !== undefined ? { prev: cloneValue(prev) } : {}),
      root: name,
    });
  };
  const deleteRecord = (collection: string, id: string) => {
    const prev = readRecordSafe(curValue.records, collection, id);
    if (prev === undefined) return;
    pushStep({
      collection,
      id,
      kind: 'recordOp',
      next: undefined,
      prev: cloneValue(prev),
    });
  };
  const deleteRoot = (name: string) => {
    const prev = readRootSafe(curValue.roots, name);
    if (prev === undefined) return;
    pushStep({ kind: 'rootOp', op: 'delete', prev, root: name });
  };
  const getValue = () =>
    params.projectForRead ? params.projectForRead(curValue) : curValue;
  const setLeafMarks = (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const leaf = getNode(path, normRoot);
    if (!leaf || !isTextNode(leaf)) return;
    const diff = diffObjectPatch(
      leaf,
      marks,
      'mark key',
      (k) => !STRUCTURAL_KEYS.has(k)
    );
    if (!diff.hasChanges) return;
    pushRootStep(
      { kind: 'setLeafMarks', next: diff.next, path, prev: diff.prev },
      normRoot
    );
  };
  const setRecord = (collection: string, id: string, value: unknown) => {
    const prev = readRecordSafe(curValue.records, collection, id);
    if (prev === undefined && value === undefined) return;
    pushStep({
      collection,
      id,
      kind: 'recordOp',
      next: value === undefined ? undefined : cloneValue(value),
      prev: prev === undefined ? undefined : cloneValue(prev),
    });
  };
  const setStoredMarks = (marks: Readonly<Record<string, unknown>> | null) => {
    assertOpen();
    curStoredMarks = marks ? cloneValue(marks) : null;
  };
  const splitLeaf = (path: Path, position: number, root?: string) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!node || !isTextNode(node)) return;
    pushRootStep(
      {
        kind: 'splitNode',
        path,
        position,
        props: copyOwnSafeProps(node, 'text'),
      },
      normRoot
    );
  };
  const moveNode = (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => {
    const normFrom = normalizeRoot(fromRoot);
    const normTo = normalizeRoot(toRoot);
    pushStep({
      from,
      ...(normFrom !== undefined ? { fromRoot: normFrom } : {}),
      kind: 'moveNode',
      to,
      ...(normTo !== undefined ? { toRoot: normTo } : {}),
    });
  };
  const splitNode = (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => {
    const normRoot = normalizeRoot(root);
    const node = getNode(path, normRoot);
    if (!node) return;
    if (isTextNode(node)) {
      splitLeaf(path, position, normRoot);
      if (path.length >= 2) {
        const [blockPath, idx] = parentAndIndex(path);
        const blockNode = getNode(blockPath, normRoot);
        pushRootStep(
          {
            kind: 'splitNode',
            path: blockPath,
            position: idx + 1,
            props: buildSplitBlockProps(
              blockNode && isElementNode(blockNode) ? blockNode : null,
              props
            ),
          },
          normRoot
        );
      }
      return;
    }
    pushRootStep(
      {
        kind: 'splitNode',
        path,
        position,
        props: buildSplitBlockProps(node, props),
      },
      normRoot
    );
  };
  const edgePoint =
    (isLast: boolean) =>
    (target?: Path | Descendant, root?: string): Point | null => {
      const normRoot = normalizeRoot(root);
      const targetPath = findNodePath(target, normRoot, true);
      return targetPath
        ? findEdgeTextPoint(targetPath, isLast, normRoot)
        : null;
    };
  const getRecRef = (collection: RecordCollectionRef, id?: string) => {
    const col = getRecordCollection(collection);
    if (id === undefined) return col;
    return col && Object.hasOwn(col, id) ? col[id] : undefined;
  };
  const deleteRecRef = (collection: RecordCollectionRef, id: string) =>
    deleteRecord(resolveCollectionKey(collection), id);
  const setRecRef = (
    collection: RecordCollectionRef,
    id: string,
    value?: unknown
  ) => setRecord(resolveCollectionKey(collection), id, value);

  const insertText = (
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
    if (typeof path === 'string') {
      insertTextAtSelection(
        path,
        offset && typeof offset === 'object' ? offset : undefined
      );
      return;
    }
    if (typeof text !== 'string' || text.length === 0) return;
    pushRootStep(
      {
        insert: text,
        kind: 'spliceText',
        offset: typeof offset === 'number' ? offset : 0,
        path,
        removed: '',
      },
      normalizeRoot(root)
    );
  };

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {},
    blocks: {},
    break: {},
    children: getRootChildren,
    command: () => false,
    createRoot,
    deleteRecord,
    deleteRoot,
    deleteText: (path, offset, length, root) => {
      if (length <= 0) return;
      const normRoot = normalizeRoot(root);
      const leaf = getNode(path, normRoot);
      if (!leaf || !isTextNode(leaf)) {
        throw new Error(`deleteText expected text node at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      pushRootStep(
        { insert: '', kind: 'spliceText', offset, path, removed },
        normRoot
      );
    },
    dom: {},
    getField: <T>(field: { readonly initial: () => T }): T =>
      stagedFields.has(field)
        ? (stagedFields.get(field) as T)
        : params.stateFields?.has(field)
          ? (params.stateFields.get(field) as T)
          : field.initial(),
    getValue,
    insertNode: (path, node, root) => {
      const [parentPath, index] = parentAndIndex(path);
      insertNodes(parentPath, index, [node], root);
    },
    insertNodes,
    insertText,
    joinNodes: (path, root) => {
      const idx = path.at(-1);
      if (idx === undefined || idx <= 0) return;
      const normRoot = normalizeRoot(root);
      const parentPath = path.slice(0, -1);
      const prevPath = [...parentPath, idx - 1];
      const prevNode = getNode(prevPath, normRoot);
      const curNode = getNode(path, normRoot);
      if (!prevNode || !curNode) return;
      const joinLeaves = (p: Path, pos: number, leaf: Descendant) =>
        pushRootStep(
          {
            kind: 'joinNodes',
            path: p,
            position: pos,
            prevProps: copyOwnSafeProps(leaf, 'text'),
          },
          normRoot
        );
      if (isElementNode(curNode)) {
        const position = isElementNode(prevNode) ? prevNode.children.length : 0;
        pushRootStep(
          {
            kind: 'joinNodes',
            path,
            position,
            prevProps: copyOwnSafeProps(curNode, 'children'),
          },
          normRoot
        );
        // Merge adjacent text leaves at the join boundary when marks match.
        if (position > 0) {
          const mergedEl = getNode(prevPath, normRoot);
          if (mergedEl && isElementNode(mergedEl)) {
            const leftLeaf = mergedEl.children[position - 1];
            const rightLeaf = mergedEl.children[position];
            if (
              leftLeaf &&
              rightLeaf &&
              isTextNode(leftLeaf) &&
              isTextNode(rightLeaf) &&
              hasSameLeafMarks(leftLeaf, rightLeaf)
            ) {
              joinLeaves(
                [...prevPath, position],
                leftLeaf.text.length,
                rightLeaf
              );
            }
          }
        }
        return;
      }
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        joinLeaves(path, prevNode.text.length, curNode);
      }
    },
    moveNode,
    pushStep,
    removeNodes,
    setLeafMarks,
    setMeta,
    setNodeProps,
    setRecord,
    setSelection,
    setStoredMarks,
    splitLeaf,
    splitNode,
    get steps() {
      return Object.freeze(recordedSteps.slice());
    },
    history: {
      withoutMerging: (fn: () => void) => {
        mergeFlag = false;
        fn();
      },
      withoutSaving: (fn: () => void) => {
        saveFlag = false;
        fn();
      },
    },
    key: () => '',
    marks: { set: setLeafMarks, setStored: setStoredMarks },
    nodes: {
      above: (
        opts?: TxNodeQueryOptions & {
          readonly type?: string | { readonly key?: string };
        }
      ) => {
        const match = opts?.match;
        const targetType =
          typeof opts?.type === 'string'
            ? opts.type
            : typeof opts?.type?.key === 'string'
              ? opts.type.key
              : undefined;
        const rawAt = opts?.at;
        const targetRoot = resolveTxTarget(opts?.root, rawAt);
        if (targetRoot === INVALID_ROOT) return undefined;
        const at: Path = Array.isArray(rawAt)
          ? rawAt
          : isRangeLike(rawAt)
            ? rawAt.anchor.path
            : isPointLike(rawAt)
              ? rawAt.path
              : rawAt === undefined
                ? (matchingTextSelection(opts?.root, targetRoot)?.anchor.path ??
                  [])
                : [];
        for (let len = at.length; len >= 1; len -= 1) {
          const p = at.slice(0, len);
          const n = getNode(p, targetRoot);
          if (
            n &&
            isElementNode(n) &&
            (!targetType || n.type === targetType) &&
            (!match || match(n, p))
          ) {
            return [n, p] as const;
          }
        }
        return undefined;
      },
      block: (opts?: TxNodeQueryOptions<ElementNode>) => blocks(opts)[0],
      blocks,
      byId: (id: string, root?: string) => {
        const normRoot = normalizeRoot(root);
        for (const [node, path] of blocks({ root: normRoot })) {
          if (node.id === id) {
            return {
              key: params.getNodeKey ? params.getNodeKey(node) : id,
              node,
              path,
              ...optRoot(normRoot),
            };
          }
        }
        return undefined;
      },
      entries,
      get: ((at?: NodeLocation, opts?: string | Record<string, unknown>) => {
        if (!Array.isArray(at)) return undefined;
        const root =
          typeof opts === 'string'
            ? opts
            : typeof opts?.root === 'string'
              ? opts.root
              : undefined;
        const found = getNode(at, root);
        return found ? ([found, at] as const) : undefined;
      }) as TxNodesHelper['get'],
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: TxPathOpts
      ) => {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const targetRoot = resolveTxTarget(opts?.root, opts?.at);
        if (targetRoot === INVALID_ROOT) return;
        const matchingTextSel = matchingTextSelection(opts?.root, targetRoot);
        let at: Path = opts?.at ?? matchingTextSel?.anchor.path ?? [0];
        let hoisted = false;
        const { schema } = params;
        if (
          opts?.at === undefined &&
          matchingTextSel !== null &&
          list.some((n) => isElementNode(n) && !schema?.isInline(n.type))
        ) {
          while (at.length > 1) {
            const parentPath = at.slice(0, -1);
            const parentNode = getNode(parentPath, targetRoot);
            if (!parentNode || !isElementNode(parentNode)) break;
            const disallowed =
              schema?.isBlockContent(parentNode.type) === false ||
              list.some(
                (n) =>
                  isElementNode(n) &&
                  schema?.allowsElementType(parentNode.type, n.type) === false
              );
            if (!parentNode.children.some(isTextNode) && !disallowed) break;
            at = parentPath;
            hoisted = true;
          }
        }
        const [parentPath, idx] = parentAndIndex(at);
        insertNodes(parentPath, idx + (hoisted ? 1 : 0), list, targetRoot);
      },
      move: (opts?: {
        readonly at?: Path;
        readonly fromRoot?: string;
        readonly root?: string;
        readonly to?: Path;
        readonly toRoot?: string;
      }) => {
        if (!opts?.at || !opts?.to) return;
        const fromRoot = normalizeRoot(opts.fromRoot ?? opts.root);
        const toRoot = normalizeRoot(opts.toRoot ?? opts.root);
        if (!getNode(opts.at, fromRoot)) return;
        if (toRoot !== undefined && !readRootSafe(curValue.roots, toRoot)) {
          return;
        }
        moveNode(opts.at, opts.to, fromRoot, toRoot);
      },
      remove: (opts?: TxPathOpts) => {
        if (!opts?.at || opts.at.length === 0) return;
        const [parentPath, idx] = parentAndIndex(opts.at);
        removeNodes(parentPath, idx, 1, normalizeRoot(opts.root));
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        opts?: TxPathOpts
      ) => {
        if (!opts?.at || opts.at.length === 0) return;
        const normRoot = normalizeRoot(opts.root);
        const [parentPath, idx] = parentAndIndex(opts.at);
        removeNodes(parentPath, idx, 1, normRoot);
        insertNodes(
          parentPath,
          idx,
          Array.isArray(nodes) ? nodes : [nodes],
          normRoot
        );
      },
      replaceChildren: (
        nodes: readonly Descendant[],
        opts?: TxPathOpts & { readonly count?: number; readonly index?: number }
      ) => {
        const at = opts?.at ?? [];
        const startIdx = opts?.index ?? 0;
        const normRoot = normalizeRoot(opts?.root);
        const target = at.length > 0 ? getNode(at, normRoot) : null;
        const existing =
          at.length === 0
            ? normRoot !== undefined
              ? getRootChildren(normRoot).length
              : getDocMainChunks(curValue).length
            : target && isElementNode(target)
              ? target.children.length
              : 0;
        const avail = Math.max(0, existing - startIdx);
        const removeCount =
          opts?.count !== undefined ? Math.min(opts.count, avail) : avail;
        if (removeCount > 0) removeNodes(at, startIdx, removeCount, normRoot);
        if (nodes.length > 0) insertNodes(at, startIdx, nodes, normRoot);
      },
      set: (props: Readonly<Record<string, unknown>>, opts?: TxPathOpts) => {
        if (opts?.at) setNodeProps(opts.at, props, opts.root);
      },
      some: (opts?: TxNodeQueryOptions) => !entries(opts).next().done,
      split: (opts?: TxPathOpts & { readonly position?: number }) => {
        if (opts?.at) {
          splitNode(opts.at, opts.position ?? 0, undefined, opts.root);
        }
      },
      toArray: (opts?: TxNodeQueryOptions) => Array.from(entries(opts)),
      unset: (keys: string | readonly string[], opts?: TxPathOpts) => {
        if (!opts?.at) return;
        const patch: Record<string, unknown> = {};
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          patch[k] = undefined;
        }
        setNodeProps(opts.at, patch, opts.root);
      },
      unwrap: (
        opts?: TxPathOpts & {
          readonly match?: (node: Descendant, path: Path) => boolean;
        }
      ) =>
        replaceWrapNode(
          opts,
          (target, at) =>
            isElementNode(target) && (!opts?.match || opts.match(target, at))
              ? cloneValue(target.children)
              : null,
          pathIsAncestor,
          (at, parentPath, idx, p) => [
            ...parentPath,
            idx + p[at.length],
            ...p.slice(at.length + 1),
          ]
        ),
      wrap: (wrapper: ElementNode, opts?: TxPathOpts) =>
        replaceWrapNode(
          opts,
          (target) => [
            { ...cloneValue(wrapper), children: [cloneValue(target)] },
          ],
          (at, p) => pathStartsWith(p, at),
          (at, _parentPath, _idx, p) => [...at, 0, ...p.slice(at.length)]
        ),
    },
    plugin: <THandle extends { readonly key: string }>(handle: THandle) =>
      (params.resolvePlugin?.(handle) ?? {}) as ExtractTxPluginAccess<THandle>,
    plugins: {},
    points: {
      after: (target: Path | Descendant, root?: string): Point | null => {
        const normRoot = normalizeRoot(root);
        const targetPath = findNodePath(target, normRoot);
        if (!targetPath || targetPath.length === 0) return null;
        const [parentPath, idx] = parentAndIndex(targetPath);
        const nextSib = [...parentPath, idx + 1];
        const nextNode = getNode(nextSib, normRoot);
        return nextNode && isTextNode(nextNode)
          ? {
              offset: 0,
              path: nextSib,
              ...(normRoot ? { root: normRoot } : {}),
            }
          : null;
      },
      end: edgePoint(true),
      start: edgePoint(false),
    },
    ranges: {},
    records: {
      delete: deleteRecRef,
      drop: deleteRecRef,
      entries: (collection: RecordCollectionRef) => {
        const col = getRecordCollection(collection);
        return col ? Object.entries(col) : [];
      },
      get: getRecRef,
      has: (collection: RecordCollectionRef, id: string) =>
        getRecRef(collection, id) !== undefined,
      patch: (
        collection: RecordCollectionRef,
        id: string,
        patch?: Record<string, unknown>
      ) => {
        const key = resolveCollectionKey(collection);
        const existing = getRecRef(key, id);
        setRecord(
          key,
          id,
          existing && typeof existing === 'object'
            ? { ...(existing as Record<string, unknown>), ...patch }
            : patch
        );
      },
      put: setRecRef,
      set: setRecRef,
    },
    roots: {
      create: createRoot,
      delete: deleteRoot,
      replace: (
        name: string,
        children: DocumentValue | readonly Descendant[]
      ) => {
        deleteRoot(name);
        createRoot(
          name,
          Array.isArray(children)
            ? children
            : (children as DocumentValue).children
        );
      },
    },
    schema: activeSchema,
    selection: Object.assign(
      () =>
        curSel as
          | (Selection & {
              readonly anchor: Point;
              readonly focus: Point;
              readonly root?: string;
            })
          | null,
      {
        collapse: (opts?: {
          readonly edge?: 'anchor' | 'end' | 'focus' | 'start';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const edge = opts?.edge ?? 'anchor';
          const [startPt, endPt] = orderRangePoints(
            curSel.anchor,
            curSel.focus
          );
          const pt =
            edge === 'focus'
              ? curSel.focus
              : edge === 'start'
                ? startPt
                : edge === 'end'
                  ? endPt
                  : curSel.anchor;
          setCollapsedSelection(pt, curSel.root);
        },
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'focus';
          readonly reverse?: boolean;
          readonly unit?: 'character' | 'line' | 'offset' | 'word';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const selRoot = curSel.root;
          const delta =
            (opts?.reverse ? -1 : 1) * Math.max(0, opts?.distance ?? 1);
          const movePt = (pt: Point): Point => {
            const leaf = getNode(pt.path, selRoot);
            const max = leaf && isTextNode(leaf) ? leaf.text.length : pt.offset;
            return {
              offset: Math.max(0, Math.min(max, pt.offset + delta)),
              path: pt.path,
            };
          };
          setSelection({
            anchor:
              opts?.edge === 'focus' ? curSel.anchor : movePt(curSel.anchor),
            focus:
              opts?.edge === 'anchor' ? curSel.focus : movePt(curSel.focus),
            kind: 'text',
            ...optRoot(curSel.root),
          });
        },
        select: setSelection,
        set: setSelection,
      }
    ),
    setField: <T>(field: { readonly initial: () => T }, value: T) => {
      assertOpen();
      stagedFields.set(field, value);
    },
    slice: {
      replace: (
        slice: any,
        opts?: {
          readonly at?: Path | Point | Selection;
          readonly root?: string;
        }
      ) => {
        if (!slice || !Array.isArray(slice.content)) return;
        const targetRoot = resolveTxTarget(opts?.root, opts?.at);
        if (targetRoot !== INVALID_ROOT) {
          insertNodes([], 0, slice.content, targetRoot);
        }
      },
    },
    table: {},
    tags: {
      add: (tag: string) => {
        assertOpen();
        txTags.add(tag);
      },
      has: (tag: string) => txTags.has(tag),
    },
    text: {
      delete: (
        pathOrOpts?: Path | Record<string, unknown>,
        offset?: number,
        length?: number,
        root?: string
      ) => txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root),
      insert: insertText,
    },
    unique: {},
    value: Object.assign(getValue, {
      get: getValue,
      replace: (next: DocumentValue | readonly Descendant[]) => {
        const nextDoc = Array.isArray(next) ? null : (next as DocumentValue);
        const nextChildren = nextDoc
          ? nextDoc.children
          : (next as readonly Descendant[]);
        const prevLen = getDocMainChunks(curValue).length;
        if (prevLen > 0) removeNodes([], 0, prevLen);
        if (nextChildren.length > 0) insertNodes([], 0, nextChildren);
        if (!nextDoc) return;

        if (nextDoc.roots) {
          for (const rName of Object.keys(nextDoc.roots)) {
            assertSafeObjectKey(rName, 'root name');
          }
        }
        diffRecordMaps(
          curValue.roots,
          nextDoc.roots,
          deleteRoot,
          (rName, kids) => {
            if (kids !== undefined) createRoot(rName, kids);
          }
        );

        const prevRecords = curValue.records ?? {};
        const nextRecords = nextDoc.records ?? {};
        const allCols = new Set([
          ...Object.keys(prevRecords),
          ...Object.keys(nextRecords),
        ]);
        for (const col of allCols) {
          diffRecordMaps(
            Object.hasOwn(prevRecords, col) ? prevRecords[col] : undefined,
            Object.hasOwn(nextRecords, col) ? nextRecords[col] : undefined,
            (id) => deleteRecord(col, id),
            (id, val) => setRecord(col, id, val)
          );
        }

        const rawMeta = (nextDoc as { metadata?: unknown }).metadata;
        const nextMeta: Readonly<Record<string, unknown>> = {
          ...(rawMeta && typeof rawMeta === 'object' ? rawMeta : {}),
          ...(nextDoc.meta && typeof nextDoc.meta === 'object'
            ? nextDoc.meta
            : {}),
        };
        const metaPatch: Record<string, unknown> = {};
        diffRecordMaps(
          curValue.meta ?? EMPTY_META,
          nextMeta,
          (k) => {
            metaPatch[k] = undefined;
          },
          (k, v) => {
            metaPatch[k] = v;
          }
        );
        if (Object.keys(metaPatch).length > 0) setMeta(metaPatch);
      },
    }),
    view: {},
  };

  const txDelete = createTxDeleteHelpers(
    txHandle,
    resolveRangeRoot,
    setCollapsedSelection
  );

  return {
    applyStagedFields: () => {
      if (!params.stateFields) return;
      for (const [field, value] of stagedFields) {
        params.stateFields.set(field, value);
      }
    },
    getCurSel: () => curSel,
    getCurStoredMarks: () => curStoredMarks,
    getCurValue: () => curValue,
    getHistoryFlags: () => ({
      ...(mergeFlag !== undefined ? { merge: mergeFlag } : {}),
      ...(saveFlag !== undefined ? { save: saveFlag } : {}),
    }),
    getSteps: () => recordedSteps,
    getTags: () => Array.from(txTags),
    hasFieldChanges: () => stagedFields.size > 0,
    seal: () => {
      sealed = true;
    },
    txHandle,
  };
}
