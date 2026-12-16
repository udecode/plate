import { chunkedGet, getDocMainChunks } from './chunk-list';
import {
  assertSafeObjectKey,
  cloneValue,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  pathIsAncestor,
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
import { createTxDeleteHelpers } from './tx-delete';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  Path,
  Point,
  Selection,
  Step,
  TextNode,
} from './types';
import { isElementNode, isTextNode } from './types';

const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const DEFAULT_TX_SCHEMA: CompiledSchema = compileSchema([]);
const STRUCTURAL_KEYS = new Set(['children', 'text', 'type']);
let splitPersistedIdCounter = 0;

function allocateSplitId(prevId: string): string {
  splitPersistedIdCounter += 1;
  const nonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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

interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(options: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly [key: string]: unknown;
    }): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => Array<readonly [ElementNode, Path]>;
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
    <T extends Descendant>(options: {
      readonly at?: NodeLocation;
      readonly match: (node: Descendant, path: Path) => node is T;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(options: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: {
      readonly at?: NodeLocation;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [any, Path]>;
  };
  readonly get: {
    <P extends { readonly key: string }>(
      at:
        | Path
        | Point
        | Selection
        | import('./types').NodeKey
        | Descendant
        | string
        | undefined,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?:
        | Path
        | Point
        | Selection
        | import('./types').NodeKey
        | Descendant
        | string,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly move: (...args: any[]) => any;
  readonly remove: (...args: any[]) => any;
  readonly replace: (...args: any[]) => any;
  readonly replaceChildren: (...args: any[]) => any;
  readonly set: (...args: any[]) => any;
  readonly some: (options?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => boolean;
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
  ): { readonly ok: boolean; readonly root?: string } => {
    const hasOpt = rawOptRoot !== undefined;
    const optRoot = normalizeRoot(rawOptRoot);
    const hasOuter = range.root !== undefined;
    const outerRoot = normalizeRoot(range.root);
    const rawAnchorRoot = readPointRoot(range.anchor);
    const rawFocusRoot = readPointRoot(range.focus);
    const hasAnchor = rawAnchorRoot !== undefined;
    const anchorRoot = normalizeRoot(rawAnchorRoot);
    const hasFocus = rawFocusRoot !== undefined;
    const focusRoot = normalizeRoot(rawFocusRoot);

    const fallback = hasOuter ? outerRoot : hasOpt ? optRoot : undefined;
    const effAnchor = hasAnchor ? anchorRoot : fallback;
    const effFocus = hasFocus ? focusRoot : fallback;
    if (effAnchor !== effFocus) return { ok: false };
    if (hasOuter && effAnchor !== outerRoot) return { ok: false };
    if (hasOpt && effAnchor !== optRoot) return { ok: false };
    return { ok: true, root: effAnchor };
  };

  const resolveTargetRoot = (
    rawOptRoot?: string,
    rawAt?: unknown
  ): { readonly ok: boolean; readonly root?: string } => {
    const hasOpt = rawOptRoot !== undefined;
    const optRoot = normalizeRoot(rawOptRoot);
    if (rawAt && typeof rawAt === 'object' && !Array.isArray(rawAt)) {
      if (
        'anchor' in rawAt &&
        'focus' in rawAt &&
        (rawAt as { readonly anchor?: unknown }).anchor &&
        (rawAt as { readonly focus?: unknown }).focus
      ) {
        return resolveRangeRoot(
          rawAt as {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          },
          rawOptRoot
        );
      }
      if ('root' in rawAt) {
        const atRawRoot = (rawAt as { readonly root?: unknown }).root;
        if (typeof atRawRoot === 'string') {
          const atRoot = normalizeRoot(atRawRoot);
          if (hasOpt && optRoot !== atRoot) return { ok: false };
          return { ok: true, root: atRoot };
        }
      }
    }
    if (hasOpt) return { ok: true, root: optRoot };
    if (rawAt === undefined && curSel?.kind === 'text') {
      return { ok: true, root: normalizeRoot(curSel.root) };
    }
    return { ok: true, root: undefined };
  };

  const findFirstTextPointInNode = (
    node: Descendant,
    path: Path,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    if (isTextNode(node)) {
      return { offset: 0, path, ...(normRoot ? { root: normRoot } : {}) };
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const pt = findFirstTextPointInNode(
        node.children[i],
        [...path, i],
        normRoot
      );
      if (pt) return pt;
    }
    return null;
  };

  const findLastTextPointInNode = (
    node: Descendant,
    path: Path,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    if (isTextNode(node)) {
      return {
        offset: node.text.length,
        path,
        ...(normRoot ? { root: normRoot } : {}),
      };
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const pt = findLastTextPointInNode(
        node.children[i],
        [...path, i],
        normRoot
      );
      if (pt) return pt;
    }
    return null;
  };

  const findFirstTextPoint = (
    targetPath: Path,
    root?: string
  ): Point | null => {
    const normRoot = normalizeRoot(root);
    if (targetPath.length === 0) {
      const list = getRootChildren(normRoot);
      for (let i = 0; i < list.length; i += 1) {
        const pt = findFirstTextPointInNode(list[i], [i], normRoot);
        if (pt) return pt;
      }
      return null;
    }
    const target = getNode(targetPath, normRoot);
    return target
      ? findFirstTextPointInNode(target, targetPath, normRoot)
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
    if (at && typeof at === 'object' && !Array.isArray(at)) {
      if ('anchor' in at && 'focus' in at && at.anchor && at.focus) {
        const resolved = resolveRangeRoot(
          at,
          hasExplicitRoot ? (normRoot ?? 'main') : undefined
        );
        if (!resolved.ok) return null;
        return {
          offset: at.anchor.offset,
          path: at.anchor.path,
          root: resolved.root,
        };
      }
      if ('path' in at && 'offset' in at) {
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
    }
    if (Array.isArray(at)) {
      const target = getNode(at, normRoot);
      if (target && isTextNode(target)) {
        return { offset: target.text.length, path: at, root: normRoot };
      }
      if (target && isElementNode(target)) {
        const pt = findLastTextPointInNode(target, at, normRoot);
        if (pt) return { offset: pt.offset, path: pt.path, root: normRoot };
      }
    }
    if (
      curSel?.kind === 'text' &&
      (!hasExplicitRoot || normRoot === normalizeRoot(curSel.root))
    ) {
      const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
      const start =
        cmp < 0 || (cmp === 0 && curSel.anchor.offset <= curSel.focus.offset)
          ? curSel.anchor
          : curSel.focus;
      return {
        offset: start.offset,
        path: start.path,
        root: hasExplicitRoot ? normRoot : normalizeRoot(curSel.root),
      };
    }
    const lastPt = findLastTextPoint([], normRoot);
    if (lastPt) {
      return { offset: lastPt.offset, path: lastPt.path, root: normRoot };
    }
    return null;
  };

  const findLastTextPoint = (targetPath: Path, root?: string): Point | null => {
    const normRoot = normalizeRoot(root);
    if (targetPath.length === 0) {
      const list = getRootChildren(normRoot);
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const pt = findLastTextPointInNode(list[i], [i], normRoot);
        if (pt) return pt;
      }
      return null;
    }
    const target = getNode(targetPath, normRoot);
    return target
      ? findLastTextPointInNode(target, targetPath, normRoot)
      : null;
  };

  const findAdjacentTextLeaf = (
    path: Path,
    direction: 'next' | 'prev',
    root?: string
  ): { readonly leaf: TextNode; readonly path: Path } | null => {
    const normRoot = normalizeRoot(root);
    let prevFound: { readonly leaf: TextNode; readonly path: Path } | null =
      null;
    let returnNext = false;
    for (const [n, p] of txHandle.nodes.entries(
      normRoot !== undefined ? { root: normRoot } : undefined
    )) {
      if (!isTextNode(n)) continue;
      if (returnNext) return { leaf: n, path: p };
      if (pathEquals(p, path)) {
        if (direction === 'prev') return prevFound;
        returnNext = true;
      } else {
        prevFound = { leaf: n, path: p };
      }
    }
    return null;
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
    const optRoot = normalizeRoot(rawOptRoot);
    const selRoot =
      curSel?.kind === 'text' ? normalizeRoot(curSel.root) : undefined;
    const selMatchesRoot =
      curSel?.kind === 'text' && (!hasOptRoot || optRoot === selRoot);

    let collapsedAfterDelete: Point | null = null;
    let targetRoot: string | undefined = optRoot;

    if (
      opts?.at &&
      typeof opts.at === 'object' &&
      !Array.isArray(opts.at) &&
      'anchor' in opts.at &&
      'focus' in opts.at &&
      opts.at.anchor &&
      opts.at.focus
    ) {
      const resolved = resolveRangeRoot(opts.at, rawOptRoot);
      if (!resolved.ok) return;
      targetRoot = resolved.root;
      const isExpanded =
        pathCompare(opts.at.anchor.path, opts.at.focus.path) !== 0 ||
        opts.at.anchor.offset !== opts.at.focus.offset;
      if (isExpanded) {
        collapsedAfterDelete = txDelete.deleteExpandedTextRange(
          opts.at.anchor,
          opts.at.focus,
          targetRoot
        );
        if (!collapsedAfterDelete) return;
      }
    } else if (!opts?.at && selMatchesRoot && curSel?.kind === 'text') {
      targetRoot = hasOptRoot ? optRoot : selRoot;
      const sel = curSel;
      const isExpanded =
        pathCompare(sel.anchor.path, sel.focus.path) !== 0 ||
        sel.anchor.offset !== sel.focus.offset;
      if (isExpanded) {
        collapsedAfterDelete = txDelete.deleteExpandedTextRange(
          sel.anchor,
          sel.focus,
          targetRoot
        );
      }
    } else if (opts?.at !== undefined) {
      const resolved = resolveTargetRoot(rawOptRoot, opts.at);
      if (!resolved.ok) return;
      targetRoot = resolved.root;
    } else if (!hasOptRoot && curSel?.kind === 'text') {
      targetRoot = selRoot;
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
      const safeOffset =
        leaf && isTextNode(leaf)
          ? Math.max(0, Math.min(pt.offset, leaf.text.length))
          : Math.max(0, pt.offset);
      pushStep({
        insert: text,
        kind: 'spliceText',
        offset: safeOffset,
        path: pt.path,
        removed: '',
        ...(pt.root !== undefined ? { root: pt.root } : {}),
      });
      if (!opts?.at && selMatchesRoot) {
        const nextPt = { offset: safeOffset + text.length, path: pt.path };
        txHandle.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(pt.root !== undefined ? { root: pt.root } : {}),
        });
      }
    } else {
      txHandle.insertNodes(
        [],
        0,
        [{ children: [{ text }], type: 'paragraph' }],
        targetRoot
      );
    }
  };

  const txHandle: Transaction = {
    anchor: () => null,
    authored: {},
    blocks: {},
    break: {},
    children: (root?: string) => getRootChildren(root),
    command: () => false,
    createRoot: (
      name,
      children = [{ children: [{ text: '' }], type: 'paragraph' }]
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
    },
    deleteRecord: (collection, id) => {
      const prev = readRecordSafe(curValue.records, collection, id);
      if (prev === undefined) return;
      pushStep({
        collection,
        id,
        kind: 'recordOp',
        next: undefined,
        prev: cloneValue(prev),
      });
    },
    deleteRoot: (name) => {
      const prev = readRootSafe(curValue.roots, name);
      if (prev === undefined) return;
      pushStep({
        kind: 'rootOp',
        op: 'delete',
        prev,
        root: name,
      });
    },
    deleteText: (path, offset, length, root) => {
      if (length <= 0) return;
      const normRoot = normalizeRoot(root);
      const leaf = getNode(path, normRoot);
      if (!leaf || !isTextNode(leaf)) {
        throw new Error(`deleteText expected text node at [${path.join(',')}]`);
      }
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      pushStep({
        insert: '',
        kind: 'spliceText',
        offset,
        path,
        removed,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    dom: {},
    getField: <T>(field: { readonly initial: () => T }): T => {
      if (stagedFields.has(field)) {
        return stagedFields.get(field) as T;
      }
      if (params.stateFields?.has(field)) {
        return params.stateFields.get(field) as T;
      }
      return field.initial();
    },
    getValue: () =>
      params.projectForRead ? params.projectForRead(curValue) : curValue,
    insertNode: (path, node, root) => {
      const parentPath = path.slice(0, -1);
      const index = path.at(-1) ?? 0;
      txHandle.insertNodes(parentPath, index, [node], root);
    },
    insertNodes: (path, index, nodes, root) => {
      if (nodes.length === 0) return;
      const normRoot = normalizeRoot(root);
      pushStep({
        index,
        insert: cloneValue(nodes),
        kind: 'spliceChildren',
        path,
        removed: [],
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    insertText: (path, offset, text, root) => {
      if (typeof (path as unknown) === 'string') {
        insertTextAtSelection(
          path as unknown as string,
          offset as unknown as
            | {
                readonly at?: Path | Point | Selection | null;
                readonly root?: string;
              }
            | undefined
        );
        return;
      }
      if (typeof text !== 'string' || text.length === 0) return;
      const normRoot = normalizeRoot(root);
      pushStep({
        insert: text,
        kind: 'spliceText',
        offset,
        path,
        removed: '',
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    joinNodes: (path, root) => {
      const idx = path.at(-1);
      if (idx === undefined || idx <= 0) return;
      const normRoot = normalizeRoot(root);
      const parentPath = path.slice(0, -1);
      const prevNode = getNode([...parentPath, idx - 1], normRoot);
      const curNode = getNode(path, normRoot);
      if (!prevNode || !curNode) return;
      if (isElementNode(curNode)) {
        const prevProps = copyOwnSafeProps(curNode, 'children');
        const position = isElementNode(prevNode) ? prevNode.children.length : 0;
        pushStep({
          kind: 'joinNodes',
          path,
          position,
          prevProps,
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
        // Merge adjacent text leaves at the join boundary when marks match.
        if (position > 0) {
          const mergedEl = getNode([...parentPath, idx - 1], normRoot);
          if (mergedEl && isElementNode(mergedEl)) {
            const leftLeaf = mergedEl.children[position - 1];
            const rightLeaf = mergedEl.children[position];
            if (
              leftLeaf &&
              rightLeaf &&
              isTextNode(leftLeaf) &&
              isTextNode(rightLeaf)
            ) {
              const leftKeys = Object.keys(leftLeaf)
                .filter((k) => k !== 'text')
                .sort();
              const rightKeys = Object.keys(rightLeaf)
                .filter((k) => k !== 'text')
                .sort();
              const sameMarks =
                leftKeys.length === rightKeys.length &&
                leftKeys.every(
                  (k, i) =>
                    k === rightKeys[i] && Object.is(leftLeaf[k], rightLeaf[k])
                );
              if (sameMarks) {
                pushStep({
                  kind: 'joinNodes',
                  path: [...parentPath, idx - 1, position],
                  position: leftLeaf.text.length,
                  prevProps: copyOwnSafeProps(rightLeaf, 'text'),
                  ...(normRoot !== undefined ? { root: normRoot } : {}),
                });
              }
            }
          }
        }
        return;
      }
      if (isTextNode(prevNode) && isTextNode(curNode)) {
        pushStep({
          kind: 'joinNodes',
          path,
          position: prevNode.text.length,
          prevProps: copyOwnSafeProps(curNode, 'text'),
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
      }
    },
    moveNode: (from, to, fromRoot, toRoot) => {
      const normFrom = normalizeRoot(fromRoot);
      const normTo = normalizeRoot(toRoot);
      pushStep({
        from,
        ...(normFrom !== undefined ? { fromRoot: normFrom } : {}),
        kind: 'moveNode',
        to,
        ...(normTo !== undefined ? { toRoot: normTo } : {}),
      });
    },
    pushStep,
    removeNodes: (path, index, count, root) => {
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
      pushStep({
        index,
        insert: [],
        kind: 'spliceChildren',
        path,
        removed,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    setLeafMarks: (path, marks, root) => {
      const normRoot = normalizeRoot(root);
      const leaf = getNode(path, normRoot);
      if (!leaf || !isTextNode(leaf)) return;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(marks)) {
        if (STRUCTURAL_KEYS.has(k)) continue;
        assertSafeObjectKey(k, 'mark key');
        prev[k] = Object.hasOwn(leaf, k) ? cloneValue(leaf[k]) : undefined;
        next[k] = marks[k] === undefined ? undefined : cloneValue(marks[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({
        kind: 'setLeafMarks',
        next,
        path,
        prev,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    setMeta: (patch) => {
      const curMeta = curValue.meta ?? EMPTY_META;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) {
        assertSafeObjectKey(k, 'meta key');
        prev[k] = Object.hasOwn(curMeta, k)
          ? cloneValue(curMeta[k])
          : undefined;
        next[k] = patch[k] === undefined ? undefined : cloneValue(patch[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({ kind: 'setMeta', next, prev });
    },
    setNodeProps: (path, props, root) => {
      const normRoot = normalizeRoot(root);
      const node = getNode(path, normRoot);
      if (!node) return;
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(props)) {
        if (k === 'children' || k === 'text') continue;
        if (
          k === 'type' &&
          (!isElementNode(node) ||
            typeof props[k] !== 'string' ||
            props[k].length === 0)
        ) {
          continue;
        }
        assertSafeObjectKey(k, 'node prop key');
        prev[k] = Object.hasOwn(node, k)
          ? cloneValue((node as Record<string, unknown>)[k])
          : undefined;
        next[k] = props[k] === undefined ? undefined : cloneValue(props[k]);
      }
      if (Object.keys(next).length === 0) return;
      pushStep({
        kind: 'setProps',
        next,
        path,
        prev,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    setRecord: (collection, id, value) => {
      const prev = readRecordSafe(curValue.records, collection, id);
      if (prev === undefined && value === undefined) return;
      pushStep({
        collection,
        id,
        kind: 'recordOp',
        next: value === undefined ? undefined : cloneValue(value),
        prev: prev === undefined ? undefined : cloneValue(prev),
      });
    },
    setSelection: (selection) => {
      assertOpen();
      const prev = curSel;
      const next = normalizeSelectionInput(selection);
      curStoredMarks = null;
      pushStep({ kind: 'setSelection', next, prev });
    },
    setStoredMarks: (marks) => {
      assertOpen();
      curStoredMarks = marks ? cloneValue(marks) : null;
    },
    splitLeaf: (path, position, root) => {
      const normRoot = normalizeRoot(root);
      const node = getNode(path, normRoot);
      if (!node || !isTextNode(node)) return;
      pushStep({
        kind: 'splitNode',
        path,
        position,
        props: copyOwnSafeProps(node, 'text'),
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    splitNode: (path, position, props, root) => {
      const normRoot = normalizeRoot(root);
      const node = getNode(path, normRoot);
      if (!node) return;
      if (isTextNode(node)) {
        pushStep({
          kind: 'splitNode',
          path,
          position,
          props: copyOwnSafeProps(node, 'text'),
          ...(normRoot !== undefined ? { root: normRoot } : {}),
        });
        if (path.length >= 2) {
          const blockPath = path.slice(0, -1);
          const childIdx = (path.at(-1) ?? 0) + 1;
          const blockNode = getNode(blockPath, normRoot);
          const blockProps =
            blockNode && isElementNode(blockNode)
              ? copyOwnSafeProps(blockNode, 'children')
              : {};
          if (
            typeof blockProps.id === 'string' &&
            (!props || !Object.hasOwn(props, 'id'))
          ) {
            blockProps.id = allocateSplitId(blockProps.id);
          }
          if (props) Object.assign(blockProps, cloneValue(props));
          pushStep({
            kind: 'splitNode',
            path: blockPath,
            position: childIdx,
            props: blockProps,
            ...(normRoot !== undefined ? { root: normRoot } : {}),
          });
        }
        return;
      }
      const blockProps = copyOwnSafeProps(node, 'children');
      if (
        typeof blockProps.id === 'string' &&
        (!props || !Object.hasOwn(props, 'id'))
      ) {
        blockProps.id = allocateSplitId(blockProps.id);
      }
      if (props) Object.assign(blockProps, cloneValue(props));
      pushStep({
        kind: 'splitNode',
        path,
        position,
        props: blockProps,
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    get steps() {
      return recordedSteps;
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
    marks: {
      set: (
        path: Path,
        marks: Readonly<Record<string, unknown>>,
        root?: string
      ) => txHandle.setLeafMarks(path, marks, root),
      setStored: (marks: Readonly<Record<string, unknown>> | null) =>
        txHandle.setStoredMarks(marks),
    },
    nodes: {
      above: (opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
        readonly type?: string | { readonly key?: string };
      }) => {
        const match = opts?.match;
        const targetType =
          typeof opts?.type === 'string'
            ? opts.type
            : opts?.type && typeof opts.type.key === 'string'
              ? opts.type.key
              : undefined;
        const rawAt = opts?.at;
        const resolved = resolveTargetRoot(opts?.root, rawAt);
        if (!resolved.ok) return undefined;
        const targetRoot = resolved.root;
        let at: Path;
        if (Array.isArray(rawAt)) {
          at = rawAt;
        } else if (
          rawAt &&
          typeof rawAt === 'object' &&
          'anchor' in rawAt &&
          rawAt.anchor &&
          Array.isArray(rawAt.anchor.path)
        ) {
          at = rawAt.anchor.path as Path;
        } else if (
          rawAt &&
          typeof rawAt === 'object' &&
          Array.isArray(rawAt.path)
        ) {
          at = rawAt.path as Path;
        } else if (
          rawAt === undefined &&
          curSel?.kind === 'text' &&
          (opts?.root === undefined ||
            normalizeRoot(opts.root) === normalizeRoot(curSel.root))
        ) {
          at = curSel.anchor.path;
        } else {
          at = [];
        }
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
      block: (opts?: {
        readonly at?: any;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly root?: string;
      }) => txHandle.nodes.blocks(opts)[0],
      blocks: (opts?: {
        readonly at?: any;
        readonly match?: (node: ElementNode, path: Path) => boolean;
        readonly root?: string;
      }) => {
        const match = opts?.match;
        const out: Array<readonly [ElementNode, Path]> = [];
        const walk = (nodes: readonly Descendant[], prefix: Path) => {
          for (let i = 0; i < nodes.length; i += 1) {
            const n = nodes[i];
            const p = [...prefix, i];
            if (isElementNode(n)) {
              if (!match || match(n, p)) out.push([n, p] as const);
              walk(n.children, p);
            }
          }
        };
        const rootNodes = getRootChildren(opts?.root);
        walk(rootNodes, []);
        return out;
      },
      byId: (id: string, root?: string) => {
        const normRoot = normalizeRoot(root);
        for (const [node, path] of txHandle.nodes.blocks({ root: normRoot })) {
          if (node.id === id) {
            return {
              key: params.getNodeKey ? params.getNodeKey(node) : id,
              node,
              path,
              ...(normRoot !== undefined ? { root: normRoot } : {}),
            };
          }
        }
        return undefined;
      },
      entries: function* entries(opts?: {
        readonly at?: any;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
      }) {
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
        const rootNodes = getRootChildren(opts?.root);
        yield* walk(rootNodes, []);
      } as TxNodesHelper['entries'],
      get: ((
        at?: Path | Selection | import('./types').NodeKey | Descendant | string,
        opts?: string | Record<string, unknown>
      ) => {
        const root =
          typeof opts === 'string'
            ? opts
            : typeof opts?.root === 'string'
              ? opts.root
              : undefined;
        if (Array.isArray(at)) {
          const found = getNode(at, root);
          return found ? ([found, at] as const) : undefined;
        }
        return undefined;
      }) as TxNodesHelper['get'],
      insert: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const list = Array.isArray(nodes) ? nodes : [nodes];
        const resolved = resolveTargetRoot(opts?.root, opts?.at);
        if (!resolved.ok) return;
        const targetRoot = resolved.root;
        const matchingTextSel =
          curSel?.kind === 'text' && normalizeRoot(curSel.root) === targetRoot
            ? curSel
            : null;
        let at: Path = opts?.at ?? matchingTextSel?.anchor.path ?? [0];
        let hoisted = false;
        if (
          opts?.at === undefined &&
          matchingTextSel !== null &&
          list.some((n) => isElementNode(n) && !params.schema?.isInline(n.type))
        ) {
          while (at.length > 1) {
            const parentPath = at.slice(0, -1);
            const parentNode = getNode(parentPath, targetRoot);
            if (!parentNode || !isElementNode(parentNode)) break;
            const disallowedBySchema =
              params.schema?.isBlockContent(parentNode.type) === false ||
              list.some(
                (n) =>
                  isElementNode(n) &&
                  params.schema?.allowsElementType(parentNode.type, n.type) ===
                    false
              );
            if (parentNode.children.some(isTextNode) || disallowedBySchema) {
              at = parentPath;
              hoisted = true;
            } else {
              break;
            }
          }
        }
        const parentPath = at.slice(0, -1);
        const index = (at.at(-1) ?? 0) + (hoisted ? 1 : 0);
        txHandle.insertNodes(parentPath, index, list, targetRoot);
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
        txHandle.moveNode(opts.at, opts.to, fromRoot, toRoot);
      },
      remove: (opts?: { readonly at?: Path; readonly root?: string }) => {
        const at = opts?.at;
        if (!at || at.length === 0) return;
        txHandle.removeNodes(
          at.slice(0, -1),
          at.at(-1) ?? 0,
          1,
          normalizeRoot(opts?.root)
        );
      },
      replace: (
        nodes: Descendant | readonly Descendant[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const at = opts?.at;
        if (!at || at.length === 0) return;
        const normRoot = normalizeRoot(opts?.root);
        const list = Array.isArray(nodes) ? nodes : [nodes];
        txHandle.removeNodes(at.slice(0, -1), at.at(-1) ?? 0, 1, normRoot);
        txHandle.insertNodes(at.slice(0, -1), at.at(-1) ?? 0, list, normRoot);
      },
      replaceChildren: (
        nodes: readonly Descendant[],
        opts?: {
          readonly at?: Path;
          readonly count?: number;
          readonly index?: number;
          readonly root?: string;
        }
      ) => {
        const at = opts?.at ?? [];
        const startIdx = opts?.index ?? 0;
        const normRoot = normalizeRoot(opts?.root);
        const existing =
          at.length === 0
            ? normRoot !== undefined
              ? getRootChildren(normRoot).length
              : getDocMainChunks(curValue).length
            : (() => {
                const target = getNode(at, normRoot);
                return target && isElementNode(target)
                  ? target.children.length
                  : 0;
              })();
        const removeCount =
          opts?.count !== undefined
            ? Math.min(opts.count, Math.max(0, existing - startIdx))
            : Math.max(0, existing - startIdx);
        if (removeCount > 0) {
          txHandle.removeNodes(at, startIdx, removeCount, normRoot);
        }
        if (nodes.length > 0) {
          txHandle.insertNodes(at, startIdx, nodes, normRoot);
        }
      },
      set: (
        props: Readonly<Record<string, unknown>>,
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        if (!opts?.at) return;
        txHandle.setNodeProps(opts.at, props, normalizeRoot(opts.root));
      },
      some: (opts?: Record<string, unknown>) =>
        !txHandle.nodes.entries(opts).next().done,
      split: (opts?: {
        readonly at?: Path;
        readonly position?: number;
        readonly root?: string;
      }) => {
        if (!opts?.at) return;
        txHandle.splitNode(
          opts.at,
          opts.position ?? 0,
          undefined,
          normalizeRoot(opts.root)
        );
      },
      toArray: (opts?: Record<string, unknown>) =>
        Array.from(txHandle.nodes.entries(opts)),
      unset: (
        keys: string | readonly string[],
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        if (!opts?.at) return;
        const list = Array.isArray(keys) ? keys : [keys];
        const patch: Record<string, unknown> = {};
        for (const k of list) patch[k] = undefined;
        txHandle.setNodeProps(opts.at, patch, normalizeRoot(opts.root));
      },
      unwrap: (opts?: {
        readonly at?: Path;
        readonly match?: (node: Descendant, path: Path) => boolean;
        readonly root?: string;
      }) => {
        const resolved = resolveTargetRoot(opts?.root, opts?.at);
        if (!resolved.ok) return;
        const targetRoot = resolved.root;
        const at =
          opts?.at ??
          (curSel?.kind === 'text' &&
          (opts?.root === undefined ||
            normalizeRoot(opts.root) === normalizeRoot(curSel.root))
            ? curSel.anchor.path.slice(0, 1)
            : undefined);
        if (!at || at.length === 0) return;
        const target = getNode(at, targetRoot);
        if (!target || !isElementNode(target)) return;
        if (opts?.match && !opts.match(target, at)) return;
        const prevSel = curSel;
        const parentPath = at.slice(0, -1);
        const idx = at.at(-1) ?? 0;
        const lifted = cloneValue(target.children);
        txHandle.removeNodes(parentPath, idx, 1, targetRoot);
        if (lifted.length > 0) {
          txHandle.insertNodes(parentPath, idx, lifted, targetRoot);
        }
        if (
          curSel === null &&
          prevSel?.kind === 'text' &&
          normalizeRoot(prevSel.root) === targetRoot &&
          pathIsAncestor(at, prevSel.anchor.path) &&
          pathIsAncestor(at, prevSel.focus.path) &&
          prevSel.anchor.path.length > at.length &&
          prevSel.focus.path.length > at.length
        ) {
          const remap = (pt: Point): Point => ({
            offset: pt.offset,
            path: [
              ...parentPath,
              idx + pt.path[at.length],
              ...pt.path.slice(at.length + 1),
            ],
          });
          txHandle.setSelection({
            anchor: remap(prevSel.anchor),
            focus: remap(prevSel.focus),
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
        }
      },
      wrap: (
        wrapper: ElementNode,
        opts?: { readonly at?: Path; readonly root?: string }
      ) => {
        const resolved = resolveTargetRoot(opts?.root, opts?.at);
        if (!resolved.ok) return;
        const targetRoot = resolved.root;
        const at =
          opts?.at ??
          (curSel?.kind === 'text' &&
          (opts?.root === undefined ||
            normalizeRoot(opts.root) === normalizeRoot(curSel.root))
            ? curSel.anchor.path.slice(0, 1)
            : undefined);
        if (!at || at.length === 0) return;
        const target = getNode(at, targetRoot);
        if (!target) return;
        const prevSel = curSel;
        const parentPath = at.slice(0, -1);
        const idx = at.at(-1) ?? 0;
        const wrapped: ElementNode = {
          ...cloneValue(wrapper),
          children: [cloneValue(target)],
        };
        txHandle.removeNodes(parentPath, idx, 1, targetRoot);
        txHandle.insertNodes(parentPath, idx, [wrapped], targetRoot);
        if (
          curSel === null &&
          prevSel?.kind === 'text' &&
          normalizeRoot(prevSel.root) === targetRoot &&
          pathIsAncestor(at, prevSel.anchor.path) &&
          pathIsAncestor(at, prevSel.focus.path)
        ) {
          const remap = (pt: Point): Point => ({
            offset: pt.offset,
            path: [...at, 0, ...pt.path.slice(at.length)],
          });
          txHandle.setSelection({
            anchor: remap(prevSel.anchor),
            focus: remap(prevSel.focus),
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
        }
      },
    },
    plugin: <THandle extends { readonly key: string }>(handle: THandle) =>
      (params.resolvePlugin?.(handle) ?? {}) as ExtractTxPluginAccess<THandle>,
    plugins: {},
    points: {
      after: (target: Path | Descendant, root?: string): Point | null => {
        const normRoot = normalizeRoot(root);
        const targetPath = Array.isArray(target)
          ? target
          : (() => {
              for (const [n, p] of txHandle.nodes.entries({ root: normRoot })) {
                if (n === target) return p;
              }
              return null;
            })();
        if (!targetPath || targetPath.length === 0) return null;
        const nextSib = [
          ...targetPath.slice(0, -1),
          (targetPath.at(-1) ?? 0) + 1,
        ];
        const nextNode = getNode(nextSib, normRoot);
        if (nextNode && isTextNode(nextNode)) {
          return {
            offset: 0,
            path: nextSib,
            ...(normRoot ? { root: normRoot } : {}),
          };
        }
        return null;
      },
      end: (target?: Path | Descendant, root?: string): Point | null => {
        const normRoot = normalizeRoot(root);
        const targetPath =
          target === undefined
            ? []
            : Array.isArray(target)
              ? target
              : (() => {
                  for (const [n, p] of txHandle.nodes.entries({
                    root: normRoot,
                  })) {
                    if (n === target) return p;
                  }
                  return null;
                })();
        if (!targetPath) return null;
        return findLastTextPoint(targetPath, normRoot);
      },
      start: (target?: Path | Descendant, root?: string): Point | null => {
        const normRoot = normalizeRoot(root);
        const targetPath =
          target === undefined
            ? []
            : Array.isArray(target)
              ? target
              : (() => {
                  for (const [n, p] of txHandle.nodes.entries({
                    root: normRoot,
                  })) {
                    if (n === target) return p;
                  }
                  return null;
                })();
        if (!targetPath) return null;
        return findFirstTextPoint(targetPath, normRoot);
      },
    },
    ranges: {},
    records: {
      delete: (collection: RecordCollectionRef, id: string) => {
        txHandle.deleteRecord(resolveCollectionKey(collection), id);
      },
      drop: (collection: RecordCollectionRef, id: string) => {
        txHandle.deleteRecord(resolveCollectionKey(collection), id);
      },
      entries: (collection: RecordCollectionRef) => {
        const key = resolveCollectionKey(collection);
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        return col ? Object.entries(col) : [];
      },
      get: (collection: RecordCollectionRef, id?: string) => {
        const key = resolveCollectionKey(collection);
        const col =
          curValue.records && Object.hasOwn(curValue.records, key)
            ? curValue.records[key]
            : undefined;
        if (id === undefined) return col;
        return col && Object.hasOwn(col, id) ? col[id] : undefined;
      },
      has: (collection: RecordCollectionRef, id: string) =>
        txHandle.records.get(collection, id) !== undefined,
      patch: (
        collection: RecordCollectionRef,
        id: string,
        patch?: Record<string, unknown>
      ) => {
        const key = resolveCollectionKey(collection);
        const existing = txHandle.records.get(key, id);
        txHandle.setRecord(
          key,
          id,
          existing && typeof existing === 'object'
            ? { ...(existing as Record<string, unknown>), ...patch }
            : patch
        );
      },
      put: (collection: RecordCollectionRef, id: string, value?: unknown) => {
        txHandle.setRecord(resolveCollectionKey(collection), id, value);
      },
      set: (collection: RecordCollectionRef, id: string, value?: unknown) => {
        txHandle.setRecord(resolveCollectionKey(collection), id, value);
      },
    },
    roots: {
      create: (name: string, children?: readonly Descendant[]) =>
        txHandle.createRoot(name, children),
      delete: (name: string) => txHandle.deleteRoot(name),
      replace: (
        name: string,
        children: DocumentValue | readonly Descendant[]
      ) => {
        const nextKids = Array.isArray(children)
          ? children
          : (children as DocumentValue).children;
        txHandle.deleteRoot(name);
        txHandle.createRoot(name, nextKids);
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
          let pt: Point = curSel.anchor;
          if (edge === 'focus') {
            pt = curSel.focus;
          } else if (edge === 'start' || edge === 'end') {
            const cmp = pathCompare(curSel.anchor.path, curSel.focus.path);
            const anchorFirst =
              cmp < 0 ||
              (cmp === 0 && curSel.anchor.offset <= curSel.focus.offset);
            pt =
              edge === 'start'
                ? anchorFirst
                  ? curSel.anchor
                  : curSel.focus
                : anchorFirst
                  ? curSel.focus
                  : curSel.anchor;
          }
          txHandle.setSelection({
            anchor: pt,
            focus: pt,
            kind: 'text',
            ...(curSel.root !== undefined ? { root: curSel.root } : {}),
          });
        },
        move: (opts?: {
          readonly distance?: number;
          readonly edge?: 'anchor' | 'focus';
          readonly reverse?: boolean;
          readonly unit?: 'character' | 'line' | 'offset' | 'word';
        }) => {
          if (!curSel || curSel.kind !== 'text') return;
          const selRoot = curSel.root;
          const dist = Math.max(0, opts?.distance ?? 1);
          const delta = opts?.reverse ? -dist : dist;
          const movePt = (pt: Point): Point => {
            const leaf = getNode(pt.path, selRoot);
            const max = leaf && isTextNode(leaf) ? leaf.text.length : pt.offset;
            const nextOffset = Math.max(0, Math.min(max, pt.offset + delta));
            return { offset: nextOffset, path: pt.path };
          };
          const nextAnchor =
            opts?.edge === 'focus' ? curSel.anchor : movePt(curSel.anchor);
          const nextFocus =
            opts?.edge === 'anchor' ? curSel.focus : movePt(curSel.focus);
          txHandle.setSelection({
            anchor: nextAnchor,
            focus: nextFocus,
            kind: 'text',
            ...(curSel.root !== undefined ? { root: curSel.root } : {}),
          });
        },
        select: (selection: Selection | null) =>
          txHandle.setSelection(selection),
        set: (selection: Selection | null) => txHandle.setSelection(selection),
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
        const resolved = resolveTargetRoot(opts?.root, opts?.at);
        if (!resolved.ok) return;
        txHandle.insertNodes([], 0, slice.content, resolved.root);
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
      ) => {
        txDelete.deleteTextFromHandle(pathOrOpts, offset, length, root);
      },
      insert: (
        pathOrText: Path | string,
        offsetOrOpts?:
          | number
          | {
              readonly at?: Path | Point | Selection | null;
              readonly root?: string;
            },
        text?: string,
        root?: string
      ) => {
        if (typeof pathOrText === 'string') {
          insertTextAtSelection(
            pathOrText,
            offsetOrOpts && typeof offsetOrOpts === 'object'
              ? offsetOrOpts
              : undefined
          );
          return;
        }
        txHandle.insertText(
          pathOrText,
          typeof offsetOrOpts === 'number' ? offsetOrOpts : 0,
          text ?? '',
          root
        );
      },
    },
    unique: {},
    value: Object.assign(() => txHandle.getValue(), {
      get: () => txHandle.getValue(),
      replace: (next: DocumentValue | readonly Descendant[]) => {
        const isArrayInput = Array.isArray(next);
        const nextDoc = isArrayInput ? null : (next as DocumentValue);
        const nextChildren = isArrayInput ? next : (nextDoc?.children ?? []);

        const prevLen = getDocMainChunks(curValue).length;
        if (prevLen > 0) txHandle.removeNodes([], 0, prevLen);
        if (nextChildren.length > 0) txHandle.insertNodes([], 0, nextChildren);

        if (!nextDoc) return;

        // Replace named roots (delete removed roots, create/update next roots)
        const prevRoots = curValue.roots;
        const nextRoots = nextDoc.roots;
        if (prevRoots) {
          for (const rName of Object.keys(prevRoots)) {
            if (!nextRoots || !Object.hasOwn(nextRoots, rName)) {
              txHandle.deleteRoot(rName);
            }
          }
        }
        if (nextRoots) {
          for (const rName of Object.keys(nextRoots)) {
            if (Object.hasOwn(nextRoots, rName)) {
              if (
                prevRoots &&
                Object.hasOwn(prevRoots, rName) &&
                sameValue(prevRoots[rName], nextRoots[rName])
              ) {
                continue;
              }
              txHandle.createRoot(rName, nextRoots[rName]);
            }
          }
        }

        // Replace records (delete stale records, upsert next records)
        const prevRecords = curValue.records;
        const nextRecords = nextDoc.records;
        if (prevRecords) {
          for (const col of Object.keys(prevRecords)) {
            if (!Object.hasOwn(prevRecords, col)) continue;
            const prevCol = prevRecords[col];
            const nextCol =
              nextRecords && Object.hasOwn(nextRecords, col)
                ? nextRecords[col]
                : undefined;
            if (!prevCol) continue;
            for (const id of Object.keys(prevCol)) {
              if (!Object.hasOwn(prevCol, id)) continue;
              if (!nextCol || !Object.hasOwn(nextCol, id)) {
                txHandle.deleteRecord(col, id);
              }
            }
          }
        }
        if (nextRecords) {
          for (const col of Object.keys(nextRecords)) {
            if (!Object.hasOwn(nextRecords, col)) continue;
            const nextCol = nextRecords[col];
            if (!nextCol) continue;
            const prevCol =
              prevRecords && Object.hasOwn(prevRecords, col)
                ? prevRecords[col]
                : undefined;
            for (const id of Object.keys(nextCol)) {
              if (!Object.hasOwn(nextCol, id)) continue;
              if (
                prevCol &&
                Object.hasOwn(prevCol, id) &&
                sameValue(prevCol[id], nextCol[id])
              ) {
                continue;
              }
              txHandle.setRecord(col, id, nextCol[id]);
            }
          }
        }

        // Replace meta / metadata (clear stale keys, set new keys)
        const prevMeta = curValue.meta ?? EMPTY_META;
        const rawMeta =
          nextDoc.meta && typeof nextDoc.meta === 'object'
            ? nextDoc.meta
            : undefined;
        const rawMetadata =
          'metadata' in nextDoc &&
          nextDoc.metadata &&
          typeof nextDoc.metadata === 'object'
            ? (nextDoc.metadata as Readonly<Record<string, unknown>>)
            : undefined;
        const nextMeta: Readonly<Record<string, unknown>> =
          rawMeta && rawMetadata
            ? { ...rawMetadata, ...rawMeta }
            : (rawMeta ?? rawMetadata ?? EMPTY_META);
        const metaPatch: Record<string, unknown> = {};
        for (const k of Object.keys(prevMeta)) {
          if (!Object.hasOwn(nextMeta, k)) {
            metaPatch[k] = undefined;
          }
        }
        for (const k of Object.keys(nextMeta)) {
          if (
            Object.hasOwn(nextMeta, k) &&
            !sameValue(prevMeta[k], nextMeta[k])
          ) {
            metaPatch[k] = nextMeta[k];
          }
        }
        if (Object.keys(metaPatch).length > 0) {
          txHandle.setMeta(metaPatch);
        }
      },
    }),
    view: {},
  };

  const txDelete = createTxDeleteHelpers({
    deleteText: txHandle.deleteText,
    findAdjacentTextLeaf,
    findFirstTextPoint,
    findLastTextPoint,
    getCurSel: () => curSel,
    getNode,
    getRootChildren,
    insertNodes: txHandle.insertNodes,
    joinNodes: txHandle.joinNodes,
    normalizeRoot,
    removeNodes: txHandle.removeNodes,
    resolveRangeRoot,
    schema: activeSchema,
    setSelection: txHandle.setSelection,
  });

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
